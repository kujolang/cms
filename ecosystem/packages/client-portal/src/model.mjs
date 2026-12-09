export const keyPattern = /^[a-z0-9][a-z0-9-]{1,63}$/u;
export const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

export function requiredFields(value, fields) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}
export function cleanText(value, maximum) {
  return typeof value === "string" && value.length <= maximum && value.trim() &&
    !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value);
}
function key(value) {
  return typeof value === "string" && keyPattern.test(value);
}
export function userId(value) {
  return Number.isSafeInteger(value) && value > 0;
}
export function readConfig(value) {
  if (!requiredFields(value, ["accounts", "projects"]) || !Array.isArray(value.accounts) || value.accounts.length > 100 ||
      !Array.isArray(value.projects) || value.projects.length > 300) throw new Error("Invalid portal configuration");
  const accounts = new Map();
  for (const row of value.accounts) {
    if (!requiredFields(row, ["id", "name", "members"]) || !key(row.id) || accounts.has(row.id) ||
        !cleanText(row.name, 90) || !Array.isArray(row.members) || row.members.length > 100 ||
        row.members.some((id) => !userId(id)) || new Set(row.members).size !== row.members.length) throw new Error("Invalid account");
    accounts.set(row.id, { id: row.id, name: row.name.trim(), members: new Set(row.members) });
  }
  const projects = new Map();
  const filenames = new Set();
  for (const row of value.projects) {
    if (!requiredFields(row, ["id", "account", "title", "description", "grants", "files"]) || !key(row.id) ||
        projects.has(row.id) || !accounts.has(row.account) || !cleanText(row.title, 100) || !cleanText(row.description, 800) ||
        !Array.isArray(row.grants) || row.grants.length > 100 || !Array.isArray(row.files) || row.files.length > 50) {
      throw new Error("Invalid project");
    }
    const account = accounts.get(row.account);
    const grants = new Map();
    for (const grant of row.grants) {
      if (!requiredFields(grant, ["user_id", "role"]) || !account.members.has(grant.user_id) || grants.has(grant.user_id) ||
          !["client", "staff"].includes(grant.role)) throw new Error("Invalid project grant");
      grants.set(grant.user_id, grant.role);
    }
    const files = new Map();
    for (const file of row.files) {
      if (!requiredFields(file, ["key", "label", "filename", "bytes", "sha256"]) || !key(file.key) || files.has(file.key) ||
          !cleanText(file.label, 100) || typeof file.filename !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.(pdf|zip|txt|png|jpg|webp)$/u.test(file.filename) ||
          filenames.has(file.filename) || !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > 8 * 1024 * 1024 ||
          typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(file.sha256)) throw new Error("Invalid project file");
      files.set(file.key, { ...file, label: file.label.trim() });
      filenames.add(file.filename);
    }
    projects.set(row.id, { id: row.id, account, title: row.title.trim(), description: row.description.trim(), grants, files });
  }
  return projects;
}
