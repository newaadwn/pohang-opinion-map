'use client';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from './I18nProvider';
import type { Kakao } from '@/lib/map/kakao';
import type { ReviewRoadview } from '@/lib/domain/types';
import { usePinnedRoadview } from './usePinnedRoadview';

/* eslint-disable @typescript-eslint/no-explicit-any */
// 반지름 100m = 약 200m 칸 안쪽. 칸 대표 지점에서 가장 가까운 로드뷰를 찾는다.
const RADIUS_M = 100;

/**
 * 플레이어용 거리 모습(카카오 로드뷰).
 * 글쓴이가 로드뷰에 핀을 꽂았으면 의견 남기기·담당자 화면과 똑같은 장면과 핀을 보여 준다.
 * 핀이 없으면 공개된 약 200m 칸 대표 지점 근처의 로드뷰를 보여 준다.
 */
export default function PlayerRoadview({ kakao, lat, lon, rv }: { kakao: Kakao; lat: number; lon: number; rv?: ReviewRoadview }) {
  return rv
    ? <PinnedPlayerRoadview kakao={kakao} lat={lat} lon={lon} rv={rv} />
    : <NearbyPlayerRoadview kakao={kakao} lat={lat} lon={lon} />;
}

function PinnedPlayerRoadview({ kakao, lat, lon, rv }: { kakao: Kakao; lat: number; lon: number; rv: ReviewRoadview }) {
  const { t } = useI18n();
  const el = useRef<HTMLDivElement>(null);
  const { status } = usePinnedRoadview(el, kakao, lat, lon, rv);
  return (
    <section className={`player-rv player-rv--${status === 'ready' ? 'ready' : status === 'error' ? 'none' : 'loading'}`} aria-label={t('player.street')}>
      <div ref={el} className="player-rv__view" />
      <p className="player-rv__label">
        <strong>{t('player.streetPin')}</strong>
        <span>{t('player.streetPinNote')}</span>
      </p>
      {status !== 'ready' ? (
        <p className="player-rv__msg" role="status">{status === 'loading' ? t('rv.loading') : t('player.streetNone')}</p>
      ) : null}
    </section>
  );
}

function NearbyPlayerRoadview({ kakao, lat, lon }: { kakao: Kakao; lat: number; lon: number }) {
  const { t } = useI18n();
  const el = useRef<HTMLDivElement>(null);
  const rv = useRef<any>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'none'>('loading');

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const view = new kakao.maps.Roadview(node);
    rv.current = view;
    const ro = new ResizeObserver(() => view.relayout?.());
    ro.observe(node);
    return () => {
      ro.disconnect();
      rv.current = null;
      node.replaceChildren();
    };
  }, [kakao]);

  useEffect(() => {
    const view = rv.current;
    if (!view) return;
    let cancelled = false;
    setStatus('loading');
    const pos = new kakao.maps.LatLng(lat, lon);
    new kakao.maps.RoadviewClient().getNearestPanoId(pos, RADIUS_M, (panoId: number | null) => {
      if (cancelled) return;
      if (panoId === null || panoId === undefined) { setStatus('none'); return; }
      view.setPanoId(panoId, pos);
      setStatus('ready');
    });
    return () => { cancelled = true; };
  }, [kakao, lat, lon]);

  return (
    <section className={`player-rv player-rv--${status}`} aria-label={t('player.street')}>
      <div ref={el} className="player-rv__view" />
      <p className="player-rv__label">
        <strong>{t('player.street')}</strong>
        <span>{t('player.streetNote')}</span>
      </p>
      {status !== 'ready' ? (
        <p className="player-rv__msg" role="status">{status === 'loading' ? t('rv.loading') : t('player.streetNone')}</p>
      ) : null}
    </section>
  );
}
