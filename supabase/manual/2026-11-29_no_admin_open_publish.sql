-- 포항 생활의견 지도 · 2026-11-29 DB 업데이트 (검토 없는 버전용 함수 추가)
-- Supabase SQL Editor에 통째로 붙여 넣고 Run 하세요. 여러 번 실행해도 결과가 같습니다.
-- 새 함수(submit_opinion_open)만 더하므로 검토 있는 버전(main 배포)의 동작은 바뀌지 않습니다.
-- 검토 없는 버전(no-admin 브랜치) 배포는 이 SQL을 실행한 DB에서만 의견을 받을 수 있습니다.
-- 내용은 supabase/migrations/20261129090000_no_admin_open_publish.sql 과 같습니다.

-- 검토 없는 버전(no-admin 브랜치): 의견을 제출하면 담당자 검토 없이 바로 공개한다.
-- 기존 submit_opinion은 그대로 두고 이름이 다른 함수만 더한다. 같은 DB를 쓰는 main(검토 있는 버전)의 동작은 바뀌지 않는다.
-- 검사(멱등·빈도 제한·지역·안내 버전·글자 수·공개 선택·정확한 핀)는 submit_opinion(2026-10-20)과 같다. 다른 점은 하나:
--   작성자가 지도 공개를 고르면 원문 앞 250자(넘치면 249자 + …)를 공개 요약으로 바로 공개하고,
--   플레이어 공개도 골랐으면 상영에도 바로 포함한다. 이력에는 0번 담당자 이름으로 'auto_publish'가 남는다.
-- 지도 공개를 고르지 않은 의견은 지금처럼 공개하지 않는다(작성자의 공개 선택은 그대로 지킨다).
-- 필요한 것: 2026-10-19(테스트 모드: 'auto_publish' 이력 종류), 2026-10-20(정확한 핀) SQL이 먼저 적용된 DB.
begin;
create or replace function public.submit_opinion_open(
 p_request_key uuid,p_fingerprint text,p_key_hash text,p_grid_version text,p_cell_x integer,p_cell_y integer,
 p_category text,p_language text,p_original_text text,p_allow_map boolean,p_allow_player boolean,p_notice_version text,
 p_review_pin jsonb default null
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare r public.submission_receipts%rowtype;v_id uuid;v_count integer;v_time timestamptz:=now();v_text text;
  v_auto boolean;v_summary text;
  v_lat double precision;v_lon double precision;v_fx double precision;v_fy double precision;v_rv jsonb;
begin
  if p_request_key is null or p_fingerprint !~ '^[0-9a-f]{64}$' or p_fingerprint is null
    or p_key_hash !~ '^[0-9a-f]{64}$' or p_key_hash is null then raise exception 'INVALID_REQUEST'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_key::text,0));
  select * into r from public.submission_receipts where request_key=p_request_key;
  if found then
    if r.fingerprint<>p_fingerprint then raise exception 'IDEMPOTENCY_CONFLICT' using errcode='P0001'; end if;
    return jsonb_build_object('reference',r.reference,'created',false,
      'published',coalesce((select o.status='published' from public.opinions o where o.id=r.opinion_id),false));
  end if;
  if not coalesce((select submissions_enabled from public.service_settings where singleton),false) then raise exception 'SUBMISSIONS_DISABLED'; end if;
  if p_grid_version is distinct from 'pohang-v1' then raise exception 'INVALID_GRID'; end if;
  if not exists(select 1 from public.allowed_cells where cell_x=p_cell_x and cell_y=p_cell_y) then raise exception 'OUTSIDE_AREA'; end if;
  if p_notice_version is distinct from (select notice_version from public.service_settings where singleton) then raise exception 'INVALID_NOTICE'; end if;
  v_text:=normalize(p_original_text,NFC);
  if v_text is null or private.nonspace_count(v_text)<10 then raise exception 'TEXT_TOO_SHORT'; end if;
  if char_length(v_text)>500 then raise exception 'TEXT_TOO_LONG'; end if;
  if p_allow_map is null or p_allow_player is null or (p_allow_player and not p_allow_map) then raise exception 'INVALID_CONSENT'; end if;
  if p_category is null or p_category not in ('transport','language','environment','other') then raise exception 'INVALID_CATEGORY'; end if;
  if p_language is null or p_language not in ('ko','en','other') then raise exception 'INVALID_LANGUAGE'; end if;
  -- 담당자 검토용 핀: 고른 칸 안의 좌표만 받는다(격자 계산은 공개 대표점 열과 같은 식, 경계 오차만 허용).
  if p_review_pin is not null and jsonb_typeof(p_review_pin)<>'null' then
    -- 객체인지 먼저 따로 본다(jsonb_object_keys는 배열이면 오류를 내고, OR의 계산 순서는 보장되지 않음).
    if jsonb_typeof(p_review_pin)<>'object' then raise exception 'INVALID_PIN'; end if;
    if jsonb_typeof(p_review_pin->'lat') is distinct from 'number' or jsonb_typeof(p_review_pin->'lon') is distinct from 'number'
      or exists(select 1 from jsonb_object_keys(p_review_pin) k where k not in ('lat','lon','roadview')) then raise exception 'INVALID_PIN'; end if;
    v_lat:=(p_review_pin->>'lat')::double precision; v_lon:=(p_review_pin->>'lon')::double precision;
    v_fx:=6371008.8*(v_lon-129.3)*(pi()/180.0)*cos(36.04*(pi()/180.0))/200.0;
    v_fy:=6371008.8*(v_lat-36.0)*(pi()/180.0)/200.0;
    if v_fx<p_cell_x-1e-6 or v_fx>p_cell_x+1+1e-6 or v_fy<p_cell_y-1e-6 or v_fy>p_cell_y+1+1e-6 then raise exception 'INVALID_PIN'; end if;
    v_rv:=nullif(p_review_pin->'roadview','null'::jsonb);
    if v_rv is not null then
      if jsonb_typeof(v_rv)<>'object' then raise exception 'INVALID_PIN'; end if;
      if jsonb_typeof(v_rv->'pano_id') is distinct from 'number' or coalesce(v_rv->>'pano_id','') !~ '^[1-9][0-9]{0,15}$'
        or exists(select 1 from jsonb_object_keys(v_rv) k where k not in ('pano_id','pin_pan','pin_tilt','view_pan','view_tilt','view_zoom'))
        or jsonb_typeof(v_rv->'pin_pan') is distinct from 'number' or jsonb_typeof(v_rv->'pin_tilt') is distinct from 'number'
        or jsonb_typeof(v_rv->'view_pan') is distinct from 'number' or jsonb_typeof(v_rv->'view_tilt') is distinct from 'number'
        or jsonb_typeof(v_rv->'view_zoom') is distinct from 'number' then raise exception 'INVALID_PIN'; end if;
      if (v_rv->>'pin_pan')::double precision not between 0 and 359.9999999 or (v_rv->>'view_pan')::double precision not between 0 and 359.9999999
        or abs((v_rv->>'pin_tilt')::double precision)>90 or abs((v_rv->>'view_tilt')::double precision)>90
        or abs((v_rv->>'view_zoom')::double precision)>3 then raise exception 'INVALID_PIN'; end if;
    end if;
  end if;
  -- Atomic counters; failed insert or rate limit rolls the whole statement back.
  insert into public.rate_buckets(key_hash,kind,window_start,count)
  values(p_key_hash,'10min',to_timestamp(floor(extract(epoch from v_time)/600)*600),1)
  on conflict(key_hash,kind,window_start) do update set count=public.rate_buckets.count+1 returning count into v_count;
  if v_count>5 then raise exception 'RATE_LIMITED'; end if;
  insert into public.rate_buckets(key_hash,kind,window_start,count)
  values(p_key_hash,'day',date_trunc('day',v_time at time zone 'UTC') at time zone 'UTC',1)
  on conflict(key_hash,kind,window_start) do update set count=public.rate_buckets.count+1 returning count into v_count;
  if v_count>20 then raise exception 'RATE_LIMITED'; end if;
  -- 검토 없는 버전: 작성자가 지도 공개를 고르면 테스트 모드와 상관없이 바로 공개한다.
  v_auto:=p_allow_map;
  if v_auto then
    -- 앞뒤 공백을 걷어 낸 원문 앞 250자(넘치면 249자 + …)를 공개 요약으로 쓴다.
    v_summary:=regexp_replace(v_text,U&'^[\0009-\000D\0020\0085\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]+|[\0009-\000D\0020\0085\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]+$','','g');
    if char_length(v_summary)>250 then v_summary:=left(v_summary,249)||'…'; end if;
    insert into public.opinions(cell_x,cell_y,category,language,original_text,allow_map,allow_player,notice_version,summary,status,include_in_player)
    values(p_cell_x,p_cell_y,p_category,p_language,v_text,p_allow_map,p_allow_player,p_notice_version,v_summary,'published',p_allow_player) returning id into v_id;
    -- 검토한 담당자가 없으므로 이력의 담당자 자리는 0번이다.
    insert into public.admin_audit_logs(opinion_id,actor_id,action,version)
    values(v_id,'00000000-0000-0000-0000-000000000000'::uuid,'auto_publish',1);
  else
    insert into public.opinions(cell_x,cell_y,category,language,original_text,allow_map,allow_player,notice_version)
    values(p_cell_x,p_cell_y,p_category,p_language,v_text,p_allow_map,p_allow_player,p_notice_version) returning id into v_id;
  end if;
  if v_lat is not null then
    insert into public.opinion_review_pins(opinion_id,lat,lon,pano_id,pin_pan,pin_tilt,view_pan,view_tilt,view_zoom)
    values(v_id,v_lat,v_lon,(v_rv->>'pano_id')::bigint,(v_rv->>'pin_pan')::double precision,(v_rv->>'pin_tilt')::double precision,
      (v_rv->>'view_pan')::double precision,(v_rv->>'view_tilt')::double precision,(v_rv->>'view_zoom')::double precision);
  end if;
  insert into public.submission_receipts(request_key,fingerprint,opinion_id) values(p_request_key,p_fingerprint,v_id) returning * into r;
  return jsonb_build_object('reference',r.reference,'created',true,'published',v_auto);
end;
$$;
revoke all on function public.submit_opinion_open(uuid,text,text,text,integer,integer,text,text,text,boolean,boolean,text,jsonb) from public,anon,authenticated;
grant execute on function public.submit_opinion_open(uuid,text,text,text,integer,integer,text,text,text,boolean,boolean,text,jsonb) to service_role;
commit;

-- 확인: 아래 결과가 1 이면 적용된 것입니다.
select count(*) as submit_opinion_open from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='submit_opinion_open';
