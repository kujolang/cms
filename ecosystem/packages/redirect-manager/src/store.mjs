import { createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalPath, readRulesCsv, rejectLoops, RuleError, writeRulesCsv } from "./rules.mjs";

const MAX_RULES = 5_000;
const DAILY_MONITOR_LIMIT = 1_000;
const MILLIS_PER_DAY = 86_400_000;

function transaction(database, operation) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = operation();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function openStore({ databasePath, monitorKey, retentionDays, now = Date.now }) {
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 1000;");
    transaction(database, () => {
      const version = database.prepare("PRAGMA user_version").get().user_version;
      if (version > 1) throw new Error("Database schema requires a newer Redirect Manager.");
      if (version === 0) {
        database.exec(`
          CREATE TABLE redirect_rules (
            source TEXT PRIMARY KEY,
            target TEXT NOT NULL,
            status INTEGER NOT NULL CHECK (status IN (301, 302, 307, 308))
          ) STRICT;
          CREATE TABLE redirect_misses (
            day INTEGER NOT NULL,
            digest TEXT NOT NULL,
            hits INTEGER NOT NULL,
            PRIMARY KEY (day, digest)
          ) STRICT;
          PRAGMA user_version = 1;
        `);
      }
    });
  } catch (error) {
    database.close();
    throw error;
  }

  const allRules = database.prepare("SELECT source, target, status FROM redirect_rules ORDER BY source");
  const list = database.prepare("SELECT source, target, status FROM redirect_rules ORDER BY source LIMIT ? OFFSET ?");
  const count = database.prepare("SELECT COUNT(*) AS total FROM redirect_rules");
  const put = database.prepare(`
    INSERT INTO redirect_rules (source, target, status) VALUES (?, ?, ?)
    ON CONFLICT(source) DO UPDATE SET target = excluded.target, status = excluded.status
  `);
  const deleteRule = database.prepare("DELETE FROM redirect_rules WHERE source = ?");
  const resolveRule = database.prepare("SELECT target, status FROM redirect_rules WHERE source = ?");
  const dayCount = database.prepare("SELECT COUNT(*) AS total FROM redirect_misses WHERE day = ?");
  const existingMiss = database.prepare("SELECT hits FROM redirect_misses WHERE day = ? AND digest = ?");
  const prune = database.prepare("DELETE FROM redirect_misses WHERE day < ?");
  const addMiss = database.prepare(`
    INSERT INTO redirect_misses (day, digest, hits) VALUES (?, ?, 1)
    ON CONFLICT(day, digest) DO UPDATE SET hits = min(2147483647, hits + 1)
  `);
  const topMisses = database.prepare(`
    SELECT digest, sum(hits) AS hits FROM redirect_misses WHERE day >= ?
    GROUP BY digest ORDER BY hits DESC, digest LIMIT ? OFFSET ?
  `);
  const today = () => Math.floor(now() / MILLIS_PER_DAY);
  const firstDay = () => today() - retentionDays + 1;
  const digestPath = (source) => createHmac("sha256", monitorKey).update(source).digest("hex");

  const store = {
    healthy() {
      return database.prepare("SELECT 1 AS ready").get().ready === 1;
    },
    list(limit, offset) {
      return { rules: list.all(limit, offset), total: count.get().total };
    },
    exportCsv() {
      return writeRulesCsv(allRules.all());
    },
    importCsv({ csv, dry_run = true, replace = false }) {
      if (typeof dry_run !== "boolean" || typeof replace !== "boolean") {
        throw new RuleError("invalid_import", "dry_run and replace must be booleans.");
      }
      const incoming = readRulesCsv(csv);
      return transaction(database, () => {
        const rules = new Map(allRules.all().map((record) => [record.source, record]));
        let inserted = 0;
        let replaced = 0;
        let unchanged = 0;
        const changes = [];
        for (const rule of incoming) {
          const current = rules.get(rule.source);
          if (current?.target === rule.target && current.status === rule.status) {
            unchanged += 1;
            continue;
          }
          if (current && !replace) {
            throw new RuleError("existing_source", "A different rule already owns " + rule.source + ".", 409);
          }
          if (current) replaced += 1;
          else inserted += 1;
          changes.push(rule);
          rules.set(rule.source, rule);
        }
        if (rules.size > MAX_RULES) throw new RuleError("rule_limit", "The site has reached its 5,000-rule limit.", 409);
        rejectLoops(rules);
        if (!dry_run) {
          for (const { source, target, status } of changes) put.run(source, target, status);
        }
        return { dry_run, inserted, replaced, unchanged };
      });
    },
    remove(source) {
      return { removed: deleteRule.run(canonicalPath(source)).changes === 1 };
    },
    resolve(source) {
      return resolveRule.get(canonicalPath(source)) ?? null;
    },
    recordMiss(source) {
      const path = canonicalPath(source);
      if (!monitorKey) return { recorded: false };
      const day = today();
      const digest = digestPath(path);
      return transaction(database, () => {
        prune.run(firstDay());
        if (dayCount.get(day).total >= DAILY_MONITOR_LIMIT && !existingMiss.get(day, digest)) {
          return { recorded: false };
        }
        addMiss.run(day, digest);
        return { recorded: true };
      });
    },
    misses(limit, offset = 0) {
      prune.run(firstDay());
      return { enabled: Boolean(monitorKey), retention_days: retentionDays, misses: topMisses.all(firstDay(), limit, offset) };
    },
    fingerprint(source) {
      if (!monitorKey) throw new RuleError("monitor_disabled", "404 monitoring is disabled.", 409);
      return { digest: digestPath(canonicalPath(source)) };
    },
    close() {
      database.close();
    },
  };
  prune.run(firstDay());
  return store;
}
