#!/usr/bin/env python3
"""Behavior regressions for the October hardening pass; stdlib only."""
import base64
import hashlib
import io
import zipfile
import datetime
import json
import http.server
import threading
import os
from pathlib import Path
import shutil
import socket
import sqlite3
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
TOKEN = 'hardening-local-fixture-token'
port = int(os.environ.get('CMS_TEST_PORT', '49407'))
with socket.socket() as probe:
    probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    probe.bind(('127.0.0.1', port))
base = f'http://127.0.0.1:{port}'

def request(method, path, body=None, headers=None, status=200):
    supplied = {'Authorization': f'Bearer {TOKEN}', 'Content-Type': 'application/json'} if headers is None else headers
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), headers=supplied, method=method)
    try:
        response = urllib.request.urlopen(req, timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        raw = response.read()
        assert response.status == status, (path, response.status, raw.decode())
        return json.loads(raw)

with tempfile.TemporaryDirectory(prefix='hardening-', dir=ROOT / 'results') as directory:
    db = Path(directory) / 'cms.db'
    env = dict(os.environ, CMS_API_PORT=str(port), CMS_DB_PATH=str(db), CMS_API_TOKEN=TOKEN,
               CMS_SITE_URL=base, CMS_WEBMCP_MAX_SCAN_RECORDS='100',
               CMS_PLUGIN_HOOK_ALLOW_HTTP='true', CMS_RATE_MAX_REQUESTS='1000', CMS_RATE_LIMIT_MODE='sqlite',
               CMS_EXTENSION_INBOX_DIR=str(Path(directory)/'inbox'), CMS_EXTENSION_STORE_DIR=str(Path(directory)/'installed'),
               CMS_MEDIA_INBOX_DIR=str(Path(directory)/'media-inbox'), CMS_MEDIA_STORE_DIR=str(Path(directory)/'media-store'), CMS_STRUCTURED_LOGS='false', CMS_AUDIT_LOG='true')
    with open(ROOT / 'results/hardening-integration.log', 'w') as log:
        server = subprocess.Popen([os.environ.get('KUJO_BIN') or shutil.which('kujo'), 'run', '--interpreter', 'backend/runtime/main.kujo'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 15
            while True:
                assert server.poll() is None, 'CMS exited; see results/hardening-integration.log'
                try:
                    request('GET', '/health')
                    break
                except (urllib.error.URLError, ConnectionError):
                    if time.monotonic() >= deadline:
                        raise
                    time.sleep(.1)
            for expiry in [int(time.time() * 1000) - 60000, (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=1)).isoformat()]:
                token = request('POST', '/v1/auth/tokens', {'label': 'expired', 'role_key': 'editor', 'expires_at': expiry}, status=201)['data']['token_secret']
                request('POST', '/v1/content-types', {'type_key': 'denied', 'label': 'Denied'}, {'Authorization': f'Bearer {token}'}, status=401)
            print('PASS realistic epoch and ISO bearer expiry')
            taxonomy = request('POST', '/v1/taxonomies', {'taxonomy_key': 'hardening', 'label': 'Hardening', 'hierarchical': True}, status=201)['data']['id']
            path = f'/v1/taxonomies/{taxonomy}/terms/bulk'
            terms = request('POST', path, {'terms': [{'name': 'Alpha', 'slug': 'alpha'}, {'name': 'Bravo', 'slug': 'bravo'}]})['data']['terms']
            ids = {term['slug']: term['id'] for term in terms}
            request('POST', path, {'terms': [{'name': 'Changed', 'slug': 'alpha', 'parent_id': ids['alpha']}]}, status=400)
            request('POST', path, {'terms': [{'name': 'Changed', 'slug': 'alpha', 'parent_id': ids['bravo']}, {'name': 'Bravo', 'slug': 'bravo', 'parent_id': ids['alpha']}]}, status=400)
            with sqlite3.connect(db) as connection:
                assert connection.execute('SELECT name, parent_id FROM taxonomy_terms WHERE id=?', (ids['alpha'],)).fetchone() == ('Alpha', None)
            print('PASS self/batch cycles rejected with atomic rollback')
            request('POST', '/v1/content-types', {'type_key': 'hardening', 'label': 'Hardening', 'singular_label': 'Item'}, status=201)
            user = request('POST', '/v1/users', {'email': 'hardening@example.test', 'username': 'hardening', 'display_name': 'Hardening', 'role_key': 'editor', 'status': 'active', 'password_hash': 'fixture-derived-hash-' + '0' * 64, 'password_salt': 'fixture-salt-00000000'}, status=201)['data']
            session = request('POST', '/v1/auth/sessions', {'user_id': user['id']}, status=201)['data']['session']['token']
            request('POST', '/v1/entries', {'content_type_key': 'hardening', 'title': 'Session draft', 'slug': 'session-draft', 'body': 'Private body', 'status': 'draft'}, {'X-CMS-Session': session, 'Content-Type': 'application/json'}, status=201)
            with sqlite3.connect(db) as connection:
                actor, details = connection.execute("SELECT actor, details_json FROM audit_log WHERE action='entry.create' ORDER BY id DESC LIMIT 1").fetchone()
                assert actor == f'user:{user["id"]}', actor
                assert json.loads(details)['request_id']
            metrics = request('GET', '/metrics')['data']['metrics']
            assert metrics['requests_total'] > 10 and metrics['unauthorized_total'] >= 2, metrics
            print('PASS persisted session audit identity, request ID and live metrics')
            entry = request('POST', '/v1/entries', {'content_type_key': 'hardening', 'title': 'Compose version', 'slug': 'compose-version', 'body': 'Body', 'status': 'draft'}, status=201)['data']
            compose_path = f'/v1/entries/{entry["id"]}/compose'
            composed = request('PATCH', compose_path, {'expected_updated_at': entry['updated_at'], 'term_ids': [ids['alpha']]})['data']['entry']
            assert str(composed['updated_at']) != str(entry['updated_at']), 'term-only compose retained stale version'
            request('PATCH', compose_path, {'expected_updated_at': entry['updated_at'], 'term_ids': [ids['bravo']]}, status=409)
            second = request('PATCH', compose_path, {'expected_updated_at': composed['updated_at'], 'entry': {'title': 'Second compose'}})['data']['entry']
            assert str(second['updated_at']) != str(composed['updated_at']), 'rapid compose reused version'
            with sqlite3.connect(db) as connection:
                details = json.loads(connection.execute("SELECT details_json FROM audit_log WHERE action='entry.compose' ORDER BY id DESC LIMIT 1").fetchone()[0])
                assert details['slug'] == 'compose-version' and details['content_type_key'] == 'hardening'
                connection.execute("INSERT INTO plugins (plugin_key,name,version,status,capabilities_json,config_json,created_at,updated_at) VALUES ('compose_hook','Compose hook','1.0.0','active','[]','{}',0,0)")
                plugin_id = connection.execute("SELECT id FROM plugins WHERE plugin_key='compose_hook'").fetchone()[0]
                connection.execute("INSERT INTO plugin_hooks (plugin_id,hook_name,handler_url,shared_secret,enabled,created_at,updated_at) VALUES (?, 'entry.updated','https://example.test/hook','fixture-secret',1,0,0)", (plugin_id,))
            subprocess.run(['bash', 'scripts/enqueue-webhook-outbox.sh'], cwd=ROOT, env=env, check=True, stdout=subprocess.DEVNULL)
            with sqlite3.connect(db) as connection:
                assert connection.execute("SELECT COUNT(*) FROM webhook_outbox WHERE event_type='entry.updated'").fetchone()[0] == 2
            subprocess.run(['bash', 'scripts/enqueue-webhook-outbox.sh'], cwd=ROOT, env=env, check=True, stdout=subprocess.DEVNULL)
            with sqlite3.connect(db) as connection:
                assert connection.execute("SELECT COUNT(*) FROM webhook_outbox WHERE event_type='entry.updated'").fetchone()[0] == 2
            print('PASS compose versions, stale-write rejection and webhook enqueue deduplication')
            with sqlite3.connect(db) as connection:
                connection.executescript('''
                    CREATE TRIGGER record_secondary_revision AFTER INSERT ON entry_revisions
                    WHEN NEW.revision_note = 'compose-receipt'
                    BEGIN
                      INSERT INTO entry_revisions (entry_id, title, slug, status, excerpt, body, meta_json,
                                                   author_id, published_at, revision_note, created_at)
                      VALUES (NEW.entry_id, NEW.title, NEW.slug, NEW.status, NEW.excerpt, NEW.body, NEW.meta_json,
                              NEW.author_id, NEW.published_at, 'secondary-revision', NEW.created_at);
                    END;
                ''')
            receipt = request('PATCH', compose_path, {
                'expected_updated_at': second['updated_at'], 'entry': {'title': 'Receipt fixture'},
                'revision_note': 'compose-receipt',
            })['data']
            assert receipt['entry']['title'] == 'Receipt fixture'
            assert receipt['revision']['revision_note'] == 'compose-receipt', receipt['revision']
            with sqlite3.connect(db) as connection:
                newest = connection.execute(
                    'SELECT id, revision_note FROM entry_revisions WHERE entry_id = ? ORDER BY id DESC LIMIT 1',
                    (entry['id'],),
                ).fetchone()
                assert newest[0] > receipt['revision']['id'] and newest[1] == 'secondary-revision', newest
                connection.execute('DROP TRIGGER record_secondary_revision')
            print('PASS compose response binds the entry, terms and its own inserted revision')

            with sqlite3.connect(db) as connection:
                rows = [(f'alpha-{i:03}', 'published', '{}') for i in range(105)]
                rows.extend([
                    ('zulu-record', 'published', '{"search_exclude": true}'),
                    ('zulu-excluded', 'published', '{"webmcp_exclude": true}'),
                    ('zulu-draft', 'draft', '{}'),
                ])
                connection.executemany(
                    'INSERT INTO entries (content_type_key, title, slug, status, excerpt, body, meta_json, author_id, '
                    "created_at, updated_at) VALUES ('hardening', 'Public fixture', ?, ?, '', 'Body', ?, '', 0, 0)",
                    rows,
                )
                public_id = connection.execute(
                    "SELECT id FROM entries WHERE content_type_key='hardening' AND slug='zulu-record'"
                ).fetchone()[0]
                connection.execute('INSERT INTO entry_terms VALUES (?, ?, 0)', (public_id, ids['alpha']))
                connection.execute(
                    "INSERT INTO entry_terms SELECT id, ?, 0 FROM entries WHERE content_type_key='hardening' AND slug='alpha-000'",
                    (ids['alpha'],),
                )
            listing = request('GET', '/v1/webmcp/content?type=hardening', headers={})['data']
            assert listing['truncated'] is True
            search = request('GET', '/v1/webmcp/search?q=Public+fixture&content_type=hardening', headers={})['data']
            assert search['returned_count'] == 5 and search['truncated'] is True, search
            taxonomy = urllib.parse.urlencode({'type': 'hardening', 'taxonomy': json.dumps({'hardening': ['Alpha']})})
            filtered = request('GET', f'/v1/webmcp/content?{taxonomy}', headers={})['data']
            assert [item['id'] for item in filtered['items']] == ['hardening:alpha-000'], filtered
            record = request('GET', '/v1/webmcp/record?id=hardening%3Azulu-record', headers={})['data']
            assert record['entry_id'] == public_id and record['searchable'] is False, record
            assert record['taxonomies'] == {'hardening': ['Alpha']}, record
            selector = urllib.parse.urlencode({'url': f'{base}/hardening/zulu-record'})
            assert request('GET', f'/v1/webmcp/record?{selector}', headers={})['data'] == record
            for slug in ['zulu-excluded', 'zulu-draft', 'missing-record']:
                request('GET', f'/v1/webmcp/record?id=hardening%3A{slug}', headers={}, status=404)
            print('PASS exact WebMCP lookup bypasses list cap and preserves publication and exclusion rules')
            archive = io.BytesIO()
            manifest = json.loads((ROOT / 'examples/extensions/starter-plugin/kujo-plugin.json').read_text())
            manifest['key'] = 'cleanup_probe'
            with zipfile.ZipFile(archive, 'w') as package:
                package.writestr('kujo-plugin.json', json.dumps(manifest))
                package.writestr('nested/asset.txt', 'fixture')
            payload = {'data_base64': base64.b64encode(archive.getvalue()).decode()}
            archive_digest = hashlib.sha256(archive.getvalue()).hexdigest()
            for route, supplied in [
                ('upload', payload),
                ('ingest', {'filename': 'pinned.zip'}),
            ]:
                (Path(directory) / 'inbox').mkdir(exist_ok=True)
                (Path(directory) / 'inbox/pinned.zip').write_bytes(archive.getvalue())
                endpoint = f'/v1/extensions/packages/{route}'
                for extra, status, code in [
                    ({'expected_sha256': 'invalid'}, 400, 'invalid_expected_package_digest'),
                    ({'expected_sha256': '0' * 64}, 422, 'package_digest_mismatch'),
                    ({'expected_kind': 'theme'}, 422, 'package_kind_mismatch'),
                ]:
                    error = request('POST', endpoint, supplied | extra, status=status)
                    assert error['error']['code'] == code, error
            assert not list((Path(directory) / 'installed').glob('package-*'))
            installed = request('POST', '/v1/extensions/packages/upload',
                                payload | {'expected_sha256': archive_digest.upper(), 'expected_kind': 'plugin'})['data']
            assert installed['package']['sha256'] == archive_digest
            staged = request('POST', '/v1/extensions/packages/ingest',
                             {'filename': 'pinned.zip', 'expected_sha256': archive_digest, 'expected_kind': 'plugin'})['data']
            assert staged['package']['sha256'] == archive_digest
            installed = staged
            print('PASS detached digest and package-kind binding through upload and staged ingestion')
            for kind in ('plugin', 'theme'):
                candidate = json.loads((ROOT / f'examples/extensions/starter-{kind}/kujo-{kind}.json').read_text())
                candidate['key'] = f'{kind}_upgrade'
                candidate['version'] = '1.0.0'
                settings = {'site_title': 'Kept Title'} if kind == 'theme' else {'service_url': 'https://fixture.example'}
                path = f'/v1/{kind}s/install'
                initial = request('POST', path, {'manifest': candidate, 'settings': settings, 'activate': True})['data'][kind]
                candidate['version'] = '1.0.1'
                upgrade_zip = io.BytesIO()
                with zipfile.ZipFile(upgrade_zip, 'w') as package:
                    package.writestr(f'kujo-{kind}.json', json.dumps(candidate))
                upgraded = request('POST', '/v1/extensions/packages/upload',
                                   {'data_base64': base64.b64encode(upgrade_zip.getvalue()).decode()})['data']['extension']
                assert upgraded['id'] == initial['id'] and upgraded['version'] == '1.0.1'
                assert upgraded['status'] == 'active'
                with sqlite3.connect(db) as connection:
                    upgraded_config = json.loads(connection.execute(f'SELECT config_json FROM {kind}s WHERE id=?', (upgraded['id'],)).fetchone()[0])
                    assert upgraded_config['settings'] == settings
            print('PASS ZIP upgrades preserve theme and plugin activation and settings')

            old_root = Path(installed['storage']['install_root'])
            victim = Path(directory) / 'victim'
            victim.mkdir()
            sentinel = victim / 'sentinel.txt'
            sentinel.write_text('must survive')
            forged = str(old_root) + '/../../victim'
            request('PATCH', f'/v1/plugins/{installed["extension"]["id"]}', {'config': {'storage': {'install_root': forged}}})
            replacement = request('POST', '/v1/extensions/packages/upload', payload)['data']
            assert sentinel.exists(), 'client-controlled cleanup deleted an outside file'
            legit_root = Path(replacement['storage']['install_root'])
            assert legit_root.parent == old_root.parent and legit_root != old_root, 'replacement reused client-controlled storage path'
            with sqlite3.connect(db) as connection:
                saved_config = json.loads(connection.execute('SELECT config_json FROM plugins WHERE id=?', (installed['extension']['id'],)).fetchone()[0])
                assert saved_config['storage']['install_root'] == str(legit_root), 'persisted replacement storage differs from receipt'
            request('POST', '/v1/extensions/packages/upload', payload)
            assert not legit_root.exists(), 'legitimate owned package replacement did not clean up'
            linked_root = Path(directory) / 'installed' / ('package-' + 'a' * 32)
            linked_root.symlink_to(victim, target_is_directory=True)
            request('PATCH', f'/v1/plugins/{installed["extension"]["id"]}', {'config': {'storage': {'install_root': str(linked_root)}}})
            request('POST', '/v1/extensions/packages/upload', payload)
            assert sentinel.exists(), 'cleanup followed a package symlink'

            for kind, key in [('plugin', 'another_plugin'), ('theme', 'cleanup_probe')]:
                other_manifest = json.loads((ROOT / f'examples/extensions/starter-{kind}/kujo-{kind}.json').read_text())
                other_manifest['key'] = key
                other_archive = io.BytesIO()
                with zipfile.ZipFile(other_archive, 'w') as package:
                    package.writestr(f'kujo-{kind}.json', json.dumps(other_manifest))
                protected = request('POST', '/v1/extensions/packages/upload', {'data_base64': base64.b64encode(other_archive.getvalue()).decode()})['data']
                protected_root = Path(protected['storage']['install_root'])
                request('PATCH', f'/v1/plugins/{installed["extension"]["id"]}', {'config': {'storage': {'install_root': str(protected_root)}}})
                request('POST', '/v1/extensions/packages/upload', payload)
                assert (protected_root / f'kujo-{kind}.json').exists(), 'cleanup crossed extension ownership'
            legacy_root = Path(directory) / 'installed' / ('package-' + 'b' * 32)
            legacy_root.mkdir()
            (legacy_root / 'legacy.txt').write_text('unproven ownership')
            request('PATCH', f'/v1/plugins/{installed["extension"]["id"]}', {'config': {'storage': {'install_root': str(legacy_root)}}})
            request('POST', '/v1/extensions/packages/upload', payload)
            assert (legacy_root / 'legacy.txt').exists(), 'unmarked legacy tree was deleted'
            print('PASS forged package cleanup containment and legitimate replacement')


            class Sink(http.server.BaseHTTPRequestHandler):
                hits = 0
                def do_GET(self):
                    Sink.hits += 1
                    self.send_response(200)
                    self.end_headers()
                    self.wfile.write(b'{}')
                def log_message(self, *_):
                    pass
            with http.server.HTTPServer(('127.0.0.1', 0), Sink) as sink:
                thread = threading.Thread(target=sink.serve_forever, daemon=True)
                thread.start()
                try:
                    manifest = {'schema': 'kujo.plugin/v1', 'key': 'egress_probe', 'name': 'Egress probe', 'abilities': [], 'connectors': [{'key': 'probe', 'label': 'Probe', 'mode': 'plugin_runtime'}]}
                    config = {'package_manifest': manifest, 'settings': {'service_url': f'http://localhost.:{sink.server_port}'}}
                    with sqlite3.connect(db) as connection:
                        connection.execute("INSERT INTO plugins (plugin_key,name,version,status,capabilities_json,config_json,created_at,updated_at) VALUES ('egress_probe','Egress probe','1.0.0','active','[]',?,0,0)", (json.dumps(config),))
                    request('POST', '/v1/ai/connectors/egress_probe-probe/health', {}, status=502)
                    assert Sink.hits == 0, 'private connector target was contacted'
                    print('PASS resolved private connector destination denied before transport')
                finally:
                    sink.shutdown()
                    thread.join()
            media = request('POST', '/v1/media/upload', {'filename': 'fixture.png', 'data_base64': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jpZkAAAAASUVORK5CYII='})['data']
            object_key = json.loads(media['meta_json'])['object_key']
            media_path = '/v1/media/files/' + object_key
            request('GET', media_path, headers={})
            with sqlite3.connect(db) as connection:
                connection.execute('UPDATE rate_limit_buckets SET count=1000')
            request('GET', media_path, headers={}, status=429)
            print('PASS public media reads enforce request quota')


        finally:
            server.terminate()
            server.wait(timeout=10)
print('Hardening integration passed')
