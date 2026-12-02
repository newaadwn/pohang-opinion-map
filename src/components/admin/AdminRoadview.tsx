'use client';
import { useRef } from 'react';
import type { Kakao } from '@/lib/map/kakao';
import type { ReviewRoadview } from '@/lib/domain/types';
import { usePinnedRoadview } from '../usePinnedRoadview';

/**
 * 담당자 상세: 글쓴이가 로드뷰에 꽂은 핀을 같은 로드뷰 지점·같은 시점으로 다시 보여 준다.
 * 핀을 다시 여는 방법은 플레이어와 같다(usePinnedRoadview).
 */
export default function AdminRoadview({ kakao, lat, lon, rv }: { kakao: Kakao; lat: number; lon: number; rv: ReviewRoadview }) {
  const el = useRef<HTMLDivElement>(null);
  const { status, look } = usePinnedRoadview(el, kakao, lat, lon, rv);

  return (
    <div className="admin-rv">
      <div className="admin-rv__stage">
        <div ref={el} className="admin-rv__view" aria-label="글쓴이가 핀을 꽂은 로드뷰" role="img" />
        {status === 'loading' ? <p className="admin-rv__msg" role="status">로드뷰를 불러오는 중…</p> : null}
        {status === 'error' ? <p className="admin-rv__msg" role="status">저장된 로드뷰 장면을 불러오지 못했습니다. 카카오 로드뷰가 바뀌었을 수 있습니다. 위 지도의 핀 위치를 참고하세요.</p> : null}
      </div>
      <div className="admin-rv__foot">
        <span className="muted small">글쓴이가 핀을 꽂을 때 보던 화면입니다. 끌어서 둘러볼 수 있습니다.</span>
        <span className="admin-rv__actions">
          <button type="button" className="btn btn--small" disabled={status !== 'ready'} onClick={() => void look('saved')}>처음 화면으로</button>
          <button type="button" className="btn btn--small" disabled={status !== 'ready'} onClick={() => void look('pin')}>핀 쪽으로 보기</button>
        </span>
      </div>
    </div>
  );
}
