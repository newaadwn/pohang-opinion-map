// 저장소 경계. Supabase와 로컬 DB(PGlite)가 같은 모양으로 구현한다.
// 실패는 HttpError(안전한 코드)로 던진다. SQL·원문은 오류에 넣지 않는다.
import type { RateEnv } from '@/lib/api/submission';
import type { AdminAudit, PublicConfig, PublicOpinion, ReviewPin } from '@/lib/domain/types';

export type SubmitParams = {
  request_key: string;
  fingerprint: string;
  key_hash: string;
  grid_version: string;
  cell_x: number;
  cell_y: number;
  category: string;
  language: string;
  original_text: string;
  allow_map: boolean;
  allow_player: boolean;
  notice_version: string;
  /** 담당자 검토용 정확한 핀(없으면 null). DB가 지원하지 않으면 저장하지 않고 등록만 한다. */
  review_pin: ReviewPin | null;
};

/** published: 검토 없는 버전(no-admin 브랜치)에서는 작성자가 지도 공개를 고르면 true다. */
export type SubmitReceipt = { reference: string; created: boolean; published?: boolean };

export type RawConfig = Partial<PublicConfig> & { test_auto_publish?: boolean; test_auto_publish_until?: string | null; review_pin?: boolean };

export interface PublicStore {
  readPublicOpinions(mode: 'browse' | 'player'): Promise<PublicOpinion[]>;
  readPublicConfig(): Promise<RawConfig>;
  submitOpinion(p: SubmitParams): Promise<SubmitReceipt>;
  /** 빈도 제한 키를 만들 때 쓰는 설정. 로컬 DB는 비밀값이 없으면 DB에 둔 값을 쓴다. */
  rateEnv(): Promise<RateEnv>;
}

export type AdminRow = {
  id: string;
  category: string;
  language: string;
  public_lat: number;
  public_lon: number;
  original_text: string;
  allow_map: boolean;
  allow_player: boolean;
  summary: string | null;
  status: string;
  include_in_player: boolean;
  version: number;
  created_at: string;
  notice_version?: string;
};

export type AdminActionParams = {
  id: string;
  expected_version: number;
  action: string;
  summary: string | null;
  include_in_player: boolean | null;
};

export type AdminActionResult = { id: string; status: string; version: number; deleted: boolean };

/** 담당자 첫 화면(전체 현황)용 집계. 삭제된 의견은 빼고 센다. rows는 최신순 최대 OVERVIEW_ROW_LIMIT건. */
export type AdminOverviewData = {
  counts: { total: number; pending: number; published: number; hidden: number; in_player: number; player_waiting: number };
  by_category: Record<string, number>;
  rows: AdminRow[];
};
export const OVERVIEW_ROW_LIMIT = 1000;

export interface OperatorStore {
  userId: string;
  listOpinions(q: { status: string; page: number; pageSize: number }): Promise<{ rows: AdminRow[]; total: number }>;
  /** review_pin은 담당자 상세에서만 돌려준다(목록·현황에는 넣지 않음). */
  getOpinion(id: string): Promise<{ row: AdminRow; audit: AdminAudit[]; review_pin: ReviewPin | null } | null>;
  action(p: AdminActionParams): Promise<AdminActionResult>;
  overview(): Promise<AdminOverviewData>;
  /** 켜면 hours시간 뒤 저절로 꺼진다. */
  setTestAutoPublish(enabled: boolean, hours: number): Promise<{ enabled: boolean; until: string | null }>;
}
