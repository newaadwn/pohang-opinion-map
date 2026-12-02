-- 플레이어에 글쓴이가 꽂은 로드뷰 핀을 보여 준다 (2026-12-03, 팀 요청: "의견 남기기 로드뷰의 핀과 플레이어 로드뷰가 똑같이 나오게").
-- 10-20 결정("정확한 핀은 담당자만")을 플레이어 로드뷰에 한해 바꾼다.
--  - player 모드 응답에만 roadview(로드뷰 지점 번호·핀 방향·보던 시점)를 더한다. 지도(browse) 응답은 그대로 4개 필드.
--  - 지도에 꽂은 정확한 좌표(lat·lon)는 여전히 공개하지 않는다. 공개 위치는 그대로 약 200m 칸 대표점.
--  - 로드뷰에 핀을 꽂지 않은 의견은 roadview 없이 나간다(플레이어는 대표점 근처 로드뷰를 보여 준다).
--  - 공개되는 범위가 넓어지므로 공개 안내 버전을 올린다(이전 화면에서 등록하면 '안내 갱신' 후 다시 등록).
begin;

create or replace function public.read_public_opinions(p_mode text default 'browse') returns jsonb
language plpgsql security invoker set search_path='' as $$
declare result jsonb; v_count integer;
begin
  if p_mode not in ('browse','player') or p_mode is null then raise exception 'INVALID_MODE'; end if;
  select coalesce(jsonb_agg(
    jsonb_build_object('public_id',o.public_id,'category',o.category,
      'location',jsonb_build_object('lat',o.public_lat,'lon',o.public_lon),'summary',o.summary)
    || case when p_mode='player' and o.pano_id is not null then jsonb_build_object('roadview',jsonb_build_object(
         'pano_id',o.pano_id,'pin_pan',o.pin_pan,'pin_tilt',o.pin_tilt,
         'view_pan',o.view_pan,'view_tilt',o.view_tilt,'view_zoom',o.view_zoom)) else '{}'::jsonb end
    order by o.created_at,o.id),'[]'::jsonb) into result from (
    select op.public_id,op.category,op.public_lat,op.public_lon,op.summary,op.created_at,op.id,
      p.pano_id,p.pin_pan,p.pin_tilt,p.view_pan,p.view_tilt,p.view_zoom
    from public.opinions op left join public.opinion_review_pins p on p.opinion_id=op.id
    where op.allow_map and op.status='published' and op.deleted_at is null and op.summary is not null
    and (p_mode='browse' or (op.allow_player and op.include_in_player))
    order by op.created_at,op.id limit 5001
  ) o;
  v_count:=jsonb_array_length(result);
  if v_count>5000 then raise exception 'PUBLIC_DATA_LIMIT'; end if;
  return jsonb_build_object('data',result);
end;
$$;
revoke all on function public.read_public_opinions(text) from public,anon,authenticated;
grant execute on function public.read_public_opinions(text) to service_role;

update public.service_settings set notice_version='2026-12-03-v3' where singleton and notice_version='2026-10-20-v2';

commit;
