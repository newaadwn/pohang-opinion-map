// 로컬 DB 모드(PGlite) 검수: 같은 API 경로가 Supabase 없이 동작하는지, 권한·멱등·공개 조건이 같은지 확인한다.
// 실행: npm run test:local  (react-server 조건으로 server-only 모듈을 불러온다)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { GET as getConfig } from '../src/app/api/public/config/route';
import { GET as getPublic } from '../src/app/api/public/opinions/route';
import { POST as postOpinion } from '../src/app/api/opinions/route';
import { closeLocalDb } from '../src/lib/backend/local-db';
import * as local from '../src/lib/backend/local';
import * as auth from '../src/lib/backend/local-auth';
import { backendMode } from '../src/lib/backend/mode';
import { representative } from '../src/lib/domain/grid';

// 환경 변수는 요청을 처리할 때 읽으므로 import 뒤에 정해도 된다.

process.env.DATA_BACKEND = 'local';
process.env.LOCAL_DB_DIR = 'memory://';
process.env.LOCAL_ADMIN_EMAIL = 'op@local.test';
process.env.LOCAL_ADMIN_PASSWORD = 'local-test-password';
delete process.env.APP_ORIGIN;
delete process.env.RATE_LIMIT_HMAC_SECRET;
delete process.env.TRUSTED_CLIENT_IP_HEADER;


const ORIGIN = 'http://localhost:3000';
type Config = { allowed_cells: { cell_x: number; cell_y: number }[]; submissions_enabled: boolean; test_auto_publish: boolean; review_pin?: boolean; notice_version: string; grid_version: string };

async function config(): Promise<Config> {
  const res = await getConfig();
  assert.equal(res.status, 200);
  return (await res.json()) as Config;
}
async function submit(cfg: Config, opts: { key?: string; text?: string; map?: boolean; player?: boolean; origin?: string; pin?: unknown } = {}) {
  const cell = cfg.allowed_cells[Math.floor(cfg.allowed_cells.length / 2)];
  const body = {
    grid_version: cfg.grid_version, cell_x: cell.cell_x, cell_y: cell.cell_y, category: 'transport', language: 'ko',
    original_text: opts.text ?? '버스 정류장 안내가 영어로도 있으면 좋겠습니다', allow_map: opts.map ?? true, allow_player: opts.player ?? true,
    notice_version: cfg.notice_version,
    ...(opts.pin === undefined ? {} : { review_pin: opts.pin }),
  };
  return postOpinion(new Request(`${ORIGIN}/api/opinions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: opts.origin ?? ORIGIN, 'idempotency-key': opts.key ?? randomUUID() },
    body: JSON.stringify(body),
  }));
}
async function publicList(mode: 'browse' | 'player') {
  const res = await getPublic(new NextRequest(`${ORIGIN}/api/public/opinions?mode=${mode}`));
  assert.equal(res.status, 200);
  return ((await res.json()) as { data: Record<string, unknown>[] }).data;
}

test('mode: explicit local, auto local only in dev without Supabase URL, never auto on Vercel or in production', () => {
  assert.equal(backendMode({ DATA_BACKEND: 'local' }), 'local');
  assert.equal(backendMode({ DATA_BACKEND: 'local', NODE_ENV: 'production' }), 'local');
  assert.equal(backendMode({}), 'local');
  assert.equal(backendMode({ NODE_ENV: 'development' }), 'local');
  assert.equal(backendMode({ NODE_ENV: 'production' }), 'supabase', '운영 빌드는 설정 누락을 로컬 DB로 덮지 않는다');
  assert.equal(backendMode({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' }), 'supabase');
  assert.equal(backendMode({ VERCEL: '1' }), 'supabase');
  assert.equal(backendMode({ DATA_BACKEND: 'supabase' }), 'supabase');
});

test('session token: signature, expiry and tampering', () => {
  const sub = randomUUID();
  const token = auth.issueSession(sub, 's'.repeat(64), 1000);
  assert.equal(auth.verifySession(token, 's'.repeat(64), 1001)?.sub, sub);
  assert.equal(auth.verifySession(token, 'x'.repeat(64), 1001), null);
  assert.equal(auth.verifySession(token, 's'.repeat(64), 1000 + auth.LOCAL_SESSION_TTL_S), null);
  const [p, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ sub: randomUUID(), iat: 1000, exp: 99999 })).toString('base64url');
  assert.equal(auth.verifySession(`${forged}.${sig}`, 's'.repeat(64), 1001), null);
  assert.equal(auth.verifySession(`${p}.`, 's'.repeat(64), 1001), null);
  assert.equal(auth.verifySession(undefined, 's'.repeat(64)), null);
  const hash = auth.hashPassword('비밀번호-123');
  assert.ok(auth.verifyPassword('비밀번호-123', hash));
  assert.ok(!auth.verifyPassword('비밀번호-124', hash));
  assert.ok(!hash.includes('비밀번호'));
});

test('local DB (no-admin): opinions with map display are published right away, without review', async () => {
  const ZERO = '00000000-0000-0000-0000-000000000000';
  try {
    const cfg = await config();
    assert.equal(cfg.grid_version, 'pohang-v1');
    assert.equal(cfg.submissions_enabled, true);
    assert.equal(cfg.test_auto_publish, false, '테스트 모드를 켜지 않아도 바로 공개된다');
    assert.equal(cfg.allowed_cells.length, 29264, '포항시 전체 격자가 처음 실행 때 열린다');

    // 다른 출처 요청은 막는다(APP_ORIGIN이 없으면 요청 주소 기준)
    assert.equal((await submit(cfg, { origin: 'https://evil.example' })).status, 403);

    // ① 지도·플레이어 공개를 고른 의견: 바로 지도와 플레이어에 나온다
    const key = randomUUID();
    const textA = '  버스 정류장 안내가 영어로도 있으면 좋겠습니다  ';
    const first = await submit(cfg, { key, text: textA });
    assert.equal(first.status, 201);
    const receipt = (await first.json()) as { reference: string; published: boolean; message: string };
    assert.match(receipt.reference, /^OP-/);
    assert.equal(receipt.published, true);
    assert.equal(receipt.message, '의견이 등록되어 바로 공개되었습니다.');
    const retry = await submit(cfg, { key, text: textA });
    assert.equal(retry.status, 200);
    const again = (await retry.json()) as { reference: string; published: boolean };
    assert.equal(again.reference, receipt.reference);
    assert.equal(again.published, true, '재시도해도 공개된 사실을 알려 준다');
    assert.equal((await submit(cfg, { key, text: '같은 키로 다른 내용을 보내면 거절합니다' })).status, 409);
    assert.equal((await submit(cfg, { text: '짧음' })).status, 422);

    const browse = await publicList('browse');
    assert.equal(browse.length, 1, '검토 없이 바로 공개된다');
    assert.equal(browse[0].summary, textA.trim(), '공개 요약은 앞뒤 공백을 걷어 낸 원문');
    const player = await publicList('player');
    assert.equal(player.length, 1, '플레이어 공개를 골랐으면 바로 상영에 포함된다');
    assert.deepEqual(Object.keys(player[0]).sort(), ['category', 'location', 'public_id', 'summary']);

    // ② 예전 화면처럼 '공개 안 함'을 보내도 서버가 지도·플레이어 공개로 정한다(공개 선택 칸 없음)
    const priv = await submit(cfg, { text: '예전 화면이 공개 안 함을 보내도 공개됩니다', map: false, player: false });
    assert.equal(priv.status, 201);
    const privBody = (await priv.json()) as { published: boolean; message: string };
    assert.equal(privBody.published, true);
    assert.equal(privBody.message, '의견이 등록되어 바로 공개되었습니다.');
    assert.equal((await publicList('browse')).length, 2);
    assert.equal((await publicList('player')).length, 2);
    // 지도만 공개처럼 앞뒤가 안 맞는 값도 거절하지 않고 둘 다 공개한다
    const mapOnly = await submit(cfg, { text: '지도만 공개를 보내도 플레이어에 나옵니다', map: false, player: true });
    assert.equal(mapOnly.status, 201);
    assert.equal((await publicList('player')).length, 3);

    // ③ 긴 의견: 지도와 플레이어에 모두 나오고, 공개 요약은 앞 249자 + …
    const long = '가'.repeat(300);
    const c = await submit(cfg, { text: long, map: true, player: false });
    assert.equal(((await c.json()) as { published: boolean }).published, true);
    const browse2 = await publicList('browse');
    assert.equal(browse2.length, 4);
    assert.ok(browse2.some((o) => o.summary === '가'.repeat(249) + '…'), '250자를 넘으면 249자 + …');
    assert.equal((await publicList('player')).length, 4, '등록한 의견은 언제나 상영에도 나온다');

    // 담당자 화면은 문제 글 숨김·삭제용으로 남는다
    assert.equal(await local.localSignIn('op@local.test', 'wrong-password'), null);
    const userId = await local.localSignIn('OP@local.test', 'local-test-password');
    assert.ok(userId);
    assert.equal(await local.localMembershipActive(userId!), true);
    const outsider = local.localOperatorStore(randomUUID());
    assert.equal((await outsider.listOpinions({ status: 'all', page: 1, pageSize: 50 })).total, 0, '담당자가 아니면 원문을 못 본다');

    const op = local.localOperatorStore(userId!);
    assert.equal((await op.listOpinions({ status: 'pending', page: 1, pageSize: 50 })).total, 0, '검토를 기다리는 의견이 없다');
    const rowA = (await op.listOpinions({ status: 'published', page: 1, pageSize: 50 })).rows.find((r) => r.summary === textA.trim())!;
    assert.ok(rowA && rowA.include_in_player);
    assert.deepEqual((await op.getOpinion(rowA.id))?.audit.map((a) => [a.action, a.actor_id]), [['auto_publish', ZERO]],
      '검토한 담당자가 없으므로 0번 이름으로 바로 공개 이력이 남는다');
    await assert.rejects(() => outsider.action({ id: rowA.id, expected_version: rowA.version, action: 'hide', summary: null, include_in_player: null }), /FORBIDDEN/);

    // 숨기면 지도·플레이어에서 바로 빠진다
    const hidden = await op.action({ id: rowA.id, expected_version: rowA.version, action: 'hide', summary: null, include_in_player: null });
    assert.equal(hidden.status, 'hidden');
    assert.equal((await publicList('browse')).length, 3);
    assert.equal((await publicList('player')).length, 3);
    assert.deepEqual((await op.getOpinion(rowA.id))?.audit.map((a) => [a.action, a.actor_id]), [['auto_publish', ZERO], ['hide', userId]]);

    // ④ 담당자 검토용 정확한 핀: 고른 칸 안 좌표만 받고, 담당자 상세에서만 보인다(공개 응답에는 없음)
    assert.equal(cfg.review_pin, true);
    const mid = cfg.allowed_cells[Math.floor(cfg.allowed_cells.length / 2)];
    const rep = representative({ grid_version: 'pohang-v1', ...mid });
    const bad = await submit(cfg, { text: '다른 칸 좌표가 섞인 핀은 거절됩니다', pin: { lat: rep.lat + 0.003, lon: rep.lon } });
    assert.equal(bad.status, 422);
    assert.equal(((await bad.json()) as { error: { code: string } }).error.code, 'INVALID_PIN');
    const rv = { pano_id: 1187902201, pin_pan: 330, pin_tilt: 12.5, view_pan: 5.5, view_tilt: -3, view_zoom: 0 };
    const pinText = '정확한 핀과 로드뷰 방향을 함께 보냅니다';
    const pinRes = await submit(cfg, { text: pinText, pin: { lat: rep.lat + 0.0002, lon: rep.lon - 0.0001, roadview: rv } });
    assert.equal(pinRes.status, 201);
    assert.equal(((await pinRes.json()) as { published: boolean }).published, true);
    const shown = await publicList('player');
    assert.equal(shown.length, 4);
    assert.ok(shown.every((o) => !('review_pin' in o) && !('lat' in o)), '공개 응답에 지도 핀 좌표는 없다');
    // 플레이어에는 글쓴이의 로드뷰 핀 장면이 그대로 나간다(핀이 없는 의견에는 없음)
    const withRv = shown.filter((o) => 'roadview' in o);
    assert.equal(withRv.length, 1);
    assert.equal(withRv[0].summary, pinText);
    assert.deepEqual(withRv[0].roadview, rv);
    assert.deepEqual(Object.keys(withRv[0]).sort(), ['category', 'location', 'public_id', 'roadview', 'summary']);
    // 공개 지도(browse)에는 로드뷰 장면도 나가지 않는다
    assert.ok((await publicList('browse')).every((o) => !('roadview' in o) && !('review_pin' in o)), '지도에는 4개 필드만');
    const pinRow = (await op.listOpinions({ status: 'published', page: 1, pageSize: 50 })).rows.find((r) => r.original_text === pinText)!;
    assert.ok(pinRow && !('review_pin' in pinRow) && !('lat' in pinRow), '목록에는 핀이 없다');
    assert.deepEqual((await op.getOpinion(pinRow.id))?.review_pin, { lat: rep.lat + 0.0002, lon: rep.lon - 0.0001, roadview: rv });
    assert.equal(await outsider.getOpinion(pinRow.id), null);

    // 삭제하면 공개에서 빠지고 핀도 함께 지워진다
    const del = await op.action({ id: pinRow.id, expected_version: pinRow.version, action: 'delete', summary: null, include_in_player: null });
    assert.equal(del.deleted, true);
    assert.equal(await op.getOpinion(pinRow.id), null);
    assert.equal((await publicList('player')).length, 3);
    assert.equal((await publicList('browse')).length, 3);

    // 담당자 첫 화면 집계: 숨김 1(①), 공개·상영 3(② 두 건, ③), 삭제한 ④는 빼고 센다
    const ov = await op.overview();
    assert.deepEqual(ov.counts, { total: 4, pending: 0, published: 3, hidden: 1, in_player: 3, player_waiting: 0 });
    assert.deepEqual(ov.by_category, { transport: 4, language: 0, environment: 0, other: 0 });
    assert.equal((await outsider.overview()).counts.total, 0);
  } finally {
    await closeLocalDb();
  }
});

test('local DB folder: data survives restart, account file is written, second server is refused', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pom-local-'));
  const saved = { dir: process.env.LOCAL_DB_DIR, email: process.env.LOCAL_ADMIN_EMAIL, pw: process.env.LOCAL_ADMIN_PASSWORD };
  process.env.LOCAL_DB_DIR = dir;
  delete process.env.LOCAL_ADMIN_EMAIL;
  delete process.env.LOCAL_ADMIN_PASSWORD;
  try {
    const cfg = await config();
    assert.equal((await submit(cfg)).status, 201);
    const file = path.join(dir, 'admin-account.txt');
    assert.ok(existsSync(file));
    const text = readFileSync(file, 'utf8');
    const password = /비밀번호: (\S+)/.exec(text)?.[1];
    assert.ok(text.includes('admin@local.test') && password);
    await closeLocalDb();

    const again = await config();
    assert.equal(again.allowed_cells.length, 29264);
    const userId = await local.localSignIn('admin@local.test', password!);
    assert.ok(userId, '다시 켜도 같은 계정으로 로그인된다');
    assert.equal((await local.localOperatorStore(userId!).listOpinions({ status: 'all', page: 1, pageSize: 10 })).total, 1);
    await closeLocalDb();

    assert.ok(!existsSync(path.join(dir, 'server.lock')), '닫으면 잠금을 푼다');
    // 다른 서버가 최근에 잠금을 갱신했으면 열지 않는다
    writeFileSync(path.join(dir, 'server.lock'), JSON.stringify({ pid: process.ppid }));
    const busy = await getConfig();
    assert.equal(busy.status, 503);
    await closeLocalDb();
    // 오래된 잠금(창을 닫아 남은 것)은 무시하고 연다
    const old = new Date(Date.now() - 60_000);
    utimesSync(path.join(dir, 'server.lock'), old, old);
    assert.equal((await getConfig()).status, 200);
    await closeLocalDb();
  } finally {
    await closeLocalDb();
    process.env.LOCAL_DB_DIR = saved.dir;
    process.env.LOCAL_ADMIN_EMAIL = saved.email;
    process.env.LOCAL_ADMIN_PASSWORD = saved.pw;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local DB: a bad setting fails before the DB is created and is not retried on every request', async () => {
  const saved = process.env.LOCAL_ADMIN_PASSWORD;
  process.env.LOCAL_ADMIN_PASSWORD = 'short';
  try {
    const started = performance.now();
    for (let i = 0; i < 20; i++) assert.equal((await getConfig()).status, 503);
    assert.ok(performance.now() - started < 2000, '실패를 잠깐 기억해 요청마다 DB를 다시 만들지 않는다');
  } finally {
    process.env.LOCAL_ADMIN_PASSWORD = saved;
    await closeLocalDb();
  }
  assert.equal((await getConfig()).status, 200, '설정을 고치면 다시 열린다');
  await closeLocalDb();
});

test('migration wrapper keeps the file and its record in one transaction', async () => {
  const { wrapMigration } = await import('../src/lib/backend/local-db');
  const sql = 'begin;\ncreate function f() returns int language plpgsql as $$ begin return 1; end; $$;\ncommit;\n';
  const wrapped = wrapMigration(sql, "x'y.sql");
  assert.equal((wrapped.match(/^begin;$/gm) ?? []).length, 1);
  assert.equal((wrapped.match(/^commit;$/gm) ?? []).length, 1);
  assert.ok(wrapped.includes("values ('x''y.sql')"));
  assert.ok(wrapped.indexOf('insert into local_app.migrations') < wrapped.lastIndexOf('commit;'));
});
