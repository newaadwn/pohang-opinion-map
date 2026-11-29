// 로컬 DB 모드 브라우저 검수(검토 없는 버전, no-admin 브랜치): 의견 등록 → 바로 지도·플레이어 공개 → 담당자 숨김, 로컬 로그인.
import { test as base, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { LOCAL_E2E_OPERATOR as OP } from '../../playwright.local.config';
import { messages } from '../../src/lib/i18n/messages';

const test = base.extend({
  // 테스트마다 다른 클라이언트로 보이게 해 등록 빈도 제한이 서로 간섭하지 않게 한다.
  context: async ({ context }, use) => {
    await context.setExtraHTTPHeaders({ 'x-test-client-ip': `10.88.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}` });
    await use(context);
  },
});

/** 허용 영역 채움 위의 한 점을 찾아 누른다(포항 전체 영역은 모양이 복잡해 상자 중앙이 바다일 수 있음). */
async function clickInsideArea(page: Page) {
  await expect(page.locator('.map-instruction')).toBeVisible();
  // 지도가 크기를 맞추며 도형을 다시 그릴 수 있어, 붙어 있는 도형에서 점을 찾을 때까지 몇 번 시도한다.
  let point: { x: number; y: number } | null = null;
  await expect.poll(async () => {
    point = await page.evaluate(() => {
      const el = document.querySelector<SVGPathElement>('.leaflet-container .leaflet-overlay-pane path:not([fill="none"])');
      const container = el?.closest('.leaflet-container');
      const ctm = el?.getScreenCTM();
      if (!el || !container || !ctm || !el.ownerSVGElement) return null;
      const box = container.getBoundingClientRect();
      const inverse = ctm.inverse();
      for (let fy = 0.5; fy < 0.9; fy += 0.04) for (let fx = 0.5; fx < 0.9; fx += 0.04) {
        for (const [x, y] of [[box.left + box.width * fx, box.top + box.height * fy], [box.left + box.width * (1 - fx), box.top + box.height * (1 - fy)]]) {
          const pt = el.ownerSVGElement.createSVGPoint(); pt.x = x; pt.y = y;
          if (el.isPointInFill(pt.matrixTransform(inverse))) return { x, y };
        }
      }
      return null;
    });
    return point;
  }, { message: '허용 영역 안의 점' }).not.toBeNull();
  await page.mouse.click(point!.x, point!.y);
}

async function submitOpinion(page: Page, text: string, opts: { player: boolean; map?: boolean }) {
  await page.goto('/submit');
  await clickInsideArea(page);
  await expect(page.locator('#f-text')).toBeVisible();
  await page.selectOption('#f-category', 'transport');
  await page.selectOption('#f-language', 'ko');
  await page.fill('#f-text', text);
  if (opts.map !== false) await page.check('#f-map');
  if (opts.player) await page.check('#f-player');
  await page.getByRole('button', { name: /의견 등록/ }).click();
  await expect(page).toHaveURL(/\/submit\/complete$/);
}

async function login(page: Page, password = OP.password) {
  await page.goto('/admin/login');
  await expect(page.getByText('로컬 DB 모드입니다')).toBeVisible();
  await page.fill('#a-email', OP.email);
  await page.fill('#a-password', password);
  await page.getByRole('button', { name: '로그인' }).click();
}

async function publicSummaries(page: Page, mode: 'browse' | 'player') {
  const r = await page.request.get(`/api/public/opinions?mode=${mode}`);
  expect(r.status()).toBe(200);
  return ((await r.json()) as { data: { summary: string }[] }).data.map((o) => o.summary);
}

async function playerIds(page: Page) {
  const r = await page.request.get('/api/public/opinions?mode=player');
  expect(r.status()).toBe(200);
  return ((await r.json()) as { data: { summary: string }[] }).data.map((o) => o.summary);
}

test('L01 (no-admin): an opinion with map and player display is published at once and plays; a private one stays private', async ({ page }) => {
  const cfg = await (await page.request.get('/api/public/config')).json();
  expect(cfg.allowed_cells.length).toBe(29264);
  expect(cfg.submissions_enabled).toBe(true);
  expect(cfg.test_auto_publish).toBe(false);

  // 지도에서 누르면 영역(원) 없이 그 자리에 핀만 꽂히고, 바로 옆을 다시 눌러도 핀이 옮겨진다.
  await page.goto('/submit');
  await clickInsideArea(page);
  const pick = page.locator('.leaflet-marker-pane .pick-pin');
  await expect(pick).toHaveCount(1);
  await expect(page.locator('.leaflet-overlay-pane path')).toHaveCount(2); // 허용 영역 채움 + 경계선뿐(원 없음)
  const before = (await pick.boundingBox())!;
  await page.mouse.click(before.x + before.width / 2 + 10, before.y + before.height + 6);
  await expect.poll(async () => Math.round(((await pick.boundingBox())!.x - before.x))).toBe(10);
  await expect(page.locator('.map-instruction')).toContainText('누른 곳에 핀을 꽂았습니다');
  // 공개 선택 안내: 검토 없이 바로 공개된다고 알린다(테스트 모드 안내는 없음)
  await expect(page.getByText('선택하면 쓴 의견과 대략 위치가 검토 없이 바로 공개됩니다.')).toBeVisible();
  await expect(page.getByText('테스트 모드')).toHaveCount(0);

  const text = `[로컬E2E] 바로 공개 의견 ${randomUUID().slice(0, 6)}`;
  await submitOpinion(page, text, { player: true });
  await expect(page.getByRole('heading', { name: '의견이 등록되어 바로 공개되었습니다.' })).toBeVisible();
  await expect(page.getByText('공개 의견 지도와 플레이어에 바로 표시됩니다.')).toBeVisible();
  await expect(page.getByRole('link', { name: /플레이어에서 보기/ })).toBeVisible();
  expect(await playerIds(page)).toContain(text);

  await page.goto('/player');
  await expect(page.locator('.case__summary')).toHaveText(text);
  await expect(page.locator('.player__status')).toContainText('상영 의견이 1건입니다');

  // 지도 공개를 고르지 않으면 등록만 되고 공개되지 않는다
  const secret = `[로컬E2E] 공개 안 함 의견 ${randomUUID().slice(0, 6)}`;
  await submitOpinion(page, secret, { player: false, map: false });
  await expect(page.getByRole('heading', { name: '의견이 등록되었습니다.' })).toBeVisible();
  await expect(page.getByText('지도 공개를 선택하지 않아 공개되지 않습니다.')).toBeVisible();
  expect(await publicSummaries(page, 'browse')).not.toContain(secret);
});

test('L02 (no-admin): a second submission makes the player auto-play without any staff step', async ({ page }) => {
  const text = `[로컬E2E] 두 번째 의견 ${randomUUID().slice(0, 6)}`;
  await submitOpinion(page, text, { player: true });
  await expect(page.getByRole('heading', { name: '의견이 등록되어 바로 공개되었습니다.' })).toBeVisible();
  expect(await playerIds(page)).toContain(text);

  // 상영 2건 → ▶로 재생
  await page.goto('/player');
  await expect(page.locator('.player__count')).toHaveText('01 / 02');
  await expect(page.locator('.player__status')).toContainText('▶ 또는 Space로 재생');
  await page.getByRole('button', { name: '재생' }).click();
  await expect(page.locator('.player__status')).toContainText('재생 중');
});

test('L03 (no-admin): the staff page stays only for takedown; hiding removes a case from the map and player at once', async ({ page }) => {
  // 틀린 비밀번호는 거절
  await login(page, 'wrong-password-123');
  await expect(page.locator('.state--error')).toContainText('이메일 또는 비밀번호를 확인해 주세요.');
  expect((await page.request.get('/api/admin/opinions')).status()).toBe(401);

  await login(page);
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { name: '전체 현황' })).toBeVisible();
  await expect(page.locator('.overview__tile', { hasText: '전체' }).locator('.overview__value')).toHaveText('3');
  await expect(page.locator('.overview__tile', { hasText: '검토 대기' }).locator('.overview__value')).toHaveText('1');

  // 의견 목록은 '공개' 탭부터 보이고, 테스트 모드 스위치는 없다
  await page.goto('/admin/opinions');
  await expect(page.getByRole('heading', { name: '등록 의견' })).toBeVisible();
  await expect(page.getByRole('tab', { name: '공개' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('테스트 모드')).toHaveCount(0);
  const target = page.locator('.admin-row', { hasText: '[로컬E2E] 바로 공개 의견' }).first();
  await expect(target).toBeVisible();
  const summary = (await target.textContent())!.match(/\[로컬E2E\] 바로 공개 의견 \w{6}/)![0];
  await target.click();
  await expect(page).toHaveURL(/\/admin\/opinions\/[0-9a-f-]{36}$/);

  // 이력: 검토한 담당자 없이 자동 공개
  await expect(page.locator('.status--published')).toBeVisible();
  await expect(page.locator('.audit li').first()).toContainText('검토 없이 바로 공개');
  await expect(page.locator('.audit li').first()).toContainText('자동(작성자 공개 선택)');

  // 숨기면 지도·플레이어에서 바로 빠진다
  await page.getByRole('button', { name: '숨김', exact: true }).click();
  await expect(page.locator('.state--ok')).toContainText('숨겼습니다');
  expect(await publicSummaries(page, 'browse')).not.toContain(summary);
  const left = await playerIds(page);
  expect(left).not.toContain(summary);
  expect(left.length).toBe(1);
});

test('L04: logout ends the local session; cross-origin writes are refused', async ({ page }) => {
  await login(page);
  await expect(page.getByRole('heading', { name: '전체 현황' })).toBeVisible();
  await page.getByRole('button', { name: '로그아웃' }).click();
  await expect(page).toHaveURL(/\/admin\/login$/);
  expect((await page.request.get('/api/admin/opinions')).status()).toBe(401);
  const res = await page.request.post('/api/admin/session', { headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, data: { email: OP.email, password: OP.password } });
  expect(res.status()).toBe(403);
});

test('L05: language from lip.center (?lang=), 15-language select, right-to-left Urdu keeps the map left-to-right', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/map?lang=vi');
  await expect(page.locator('.site-nav').getByRole('link', { name: messages.vi['nav.submit'] })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
  const select = page.getByRole('combobox', { name: messages.vi['nav.language'] });
  await expect(select).toHaveValue('vi');
  await expect(select.locator('option')).toHaveCount(15);
  // 다른 표기(zh-CN)도 알아듣는다
  await page.goto('/map?lang=zh-CN');
  await expect(page.locator('.site-nav').getByRole('link', { name: messages.zh['nav.submit'] })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans');
  // 직접 고르기: 우르두어는 화면이 오른쪽→왼쪽, 지도는 그대로
  await page.getByRole('combobox', { name: messages.zh['nav.language'] }).selectOption('ur');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.site-nav').getByRole('link', { name: messages.ur['nav.submit'] })).toBeVisible();
  // 다음 화면에서도 유지되고(주소 값 없음), 모르는 값은 무시한다
  await page.goto('/submit');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('.leaflet-host').first()).toHaveCSS('direction', 'ltr');
  await page.goto('/submit?lang=fr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ur');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  // 한국어로 되돌리기
  await page.goto('/map?lang=ko');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.locator('.site-nav').getByRole('link', { name: messages.ko['nav.submit'] })).toBeVisible();
});
