import { assertSameOrigin, fromHttpError, HttpError, isUuid, json, logRequest, readJsonObject } from '@/lib/api/http';
import { fingerprint, rateKeyHash } from '@/lib/api/submission';
import { validateSubmission, ValidationError } from '@/lib/domain/validation';
import { publicStore } from '@/lib/backend';

export const dynamic = 'force-dynamic';

// 검토 없는 버전(no-admin 브랜치): 등록하면 지도와 플레이어에 바로 공개된다.
// MESSAGE는 같은 요청 키로 다시 보냈는데 그사이 담당자가 숨기거나 지운 경우에만 쓰인다.
const MESSAGE = '의견이 등록되었습니다.';
const MESSAGE_PUBLISHED = '의견이 등록되어 바로 공개되었습니다.';
const SHAPE_ERRORS = new Set(['INVALID_BODY', 'INVALID_FIELDS']);

export async function POST(request: Request) {
  const started = performance.now();
  try {
    assertSameOrigin(request);
    const key = request.headers.get('idempotency-key');
    if (!isUuid(key)) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY');
    const body = await readJsonObject(request);
    let submission;
    try {
      // 검토 없는 버전(no-admin 브랜치): 등록한 의견은 언제나 지도와 플레이어에 바로 공개한다.
      // 공개 선택 칸을 없앴으므로, 요청이 무엇을 보내든 서버가 둘 다 '공개'로 정한다.
      submission = validateSubmission({ ...body, allow_map: true, allow_player: true }, null);
    } catch (e) {
      if (e instanceof ValidationError) {
        const field = e.code === 'INVALID_CELL' || e.code === 'INVALID_GRID' || e.code === 'INVALID_PIN' ? 'location' : e.field;
        throw new HttpError(SHAPE_ERRORS.has(e.code) ? 400 : 422, e.code, field);
      }
      throw e;
    }
    const store = await publicStore();
    const keyHash = rateKeyHash(request.headers, await store.rateEnv());
    const receipt = await store.submitOpinion({
      request_key: key.toLowerCase(),
      fingerprint: fingerprint(submission),
      key_hash: keyHash,
      grid_version: submission.grid_version,
      cell_x: submission.cell_x,
      cell_y: submission.cell_y,
      category: submission.category,
      language: submission.language,
      original_text: submission.original_text,
      allow_map: submission.allow_map,
      allow_player: submission.allow_player,
      notice_version: submission.notice_version,
      review_pin: submission.review_pin ?? null,
    });
    const status = receipt.created ? 201 : 200;
    const published = receipt.published === true;
    logRequest('opinions', status, started);
    return json({ reference: receipt.reference, message: published ? MESSAGE_PUBLISHED : MESSAGE, published }, status);
  } catch (e) {
    const res = fromHttpError(e);
    logRequest('opinions', res.status, started, e instanceof HttpError ? e.code : 'UNEXPECTED');
    return res;
  }
}
