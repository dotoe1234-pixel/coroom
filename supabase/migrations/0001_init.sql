-- coroom 초기 스키마 마이그레이션
-- PRD.md 3.2~3.6 절 그대로 반영 (rooms / profiles / reservations, 겹침 방지, RLS)
-- 실행 대상: Supabase Postgres (SQL Editor 또는 `supabase db push`)

-- ============================================================
-- 0. 확장(extension)
-- ============================================================
create extension if not exists pgcrypto;   -- gen_random_uuid()
create extension if not exists btree_gist; -- EXCLUDE 제약에서 = / && 연산자 함께 사용

-- ============================================================
-- 1. rooms (PRD 3.2)
-- ============================================================
create table if not exists rooms (
  id          uuid primary key default gen_random_uuid(),
  room_no     smallint not null unique,
  name        text not null,
  capacity    smallint not null default 4,
  location    text,
  is_active   boolean not null default true,
  created_at  timestamptz not null default now()
);

comment on table rooms is '회의실 마스터 (1~6번 고정, 동적 추가/삭제는 1차 범위 외)';

-- 시드 데이터 (PRD 3.2 예시 + xlsx 회의실목록 시트 실측 반영)
insert into rooms (room_no, name, capacity, location)
values
  (1, '1번 회의실 (소회의실 A)', 4,  '3층'),
  (2, '2번 회의실 (소회의실 B)', 4,  '3층'),
  (3, '3번 회의실 (중회의실 A)', 8,  '3층'),
  (4, '4번 회의실 (중회의실 B)', 8,  '4층'),
  (5, '5번 회의실 (대회의실)',   16, '4층'),
  (6, '6번 회의실 (스튜디오)',   6,  '4층')
on conflict (room_no) do nothing;

-- ============================================================
-- 2. profiles (PRD 3.3)
-- ============================================================
create table if not exists profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  email        text,
  department   text,
  role         text not null default 'member' check (role in ('member', 'admin')),
  created_at   timestamptz not null default now()
);

comment on table profiles is 'auth.users 확장 프로필 (표시 이름, 부서, 권한)';

-- 신규 가입 시 profiles 행 자동 생성 트리거
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function handle_new_user();

-- ============================================================
-- 3. reservations (PRD 3.4)
-- ============================================================
create table if not exists reservations (
  id             uuid primary key default gen_random_uuid(),
  room_id        uuid not null references rooms(id),
  user_id        uuid not null references profiles(id),
  reserver_name  text not null,
  title          text not null,
  start_at       timestamptz not null,
  end_at         timestamptz not null check (end_at > start_at),
  memo           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

comment on table reservations is '예약 현황 보드 핵심 테이블 (회의실 x 시간대)';

create index if not exists idx_reservations_room_start
  on reservations (room_id, start_at);

create index if not exists idx_reservations_start_at
  on reservations (start_at);

-- updated_at 자동 갱신 트리거
create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_reservations_updated_at on reservations;
create trigger trg_reservations_updated_at
  before update on reservations
  for each row execute function set_updated_at();

-- ============================================================
-- 4. 시간 겹침 방지 제약 (PRD 3.5)
-- ============================================================
alter table reservations
  drop constraint if exists reservations_no_overlap;

alter table reservations
  add constraint reservations_no_overlap
  exclude using gist (
    room_id with =,
    tstzrange(start_at, end_at, '[)') with &&
  );

-- ============================================================
-- 5. RLS (PRD 3.6)
-- ============================================================
alter table rooms enable row level security;
alter table profiles enable row level security;
alter table reservations enable row level security;

-- rooms: 전체 공개 조회, 관리자만 쓰기
drop policy if exists "rooms 전체 공개 조회" on rooms;
create policy "rooms 전체 공개 조회"
  on rooms for select
  to anon, authenticated
  using (true);

drop policy if exists "rooms 관리자만 생성" on rooms;
create policy "rooms 관리자만 생성"
  on rooms for insert
  to authenticated
  with check (exists (
    select 1 from profiles p where p.id = auth.uid() and p.role = 'admin'
  ));

drop policy if exists "rooms 관리자만 수정" on rooms;
create policy "rooms 관리자만 수정"
  on rooms for update
  to authenticated
  using (exists (
    select 1 from profiles p where p.id = auth.uid() and p.role = 'admin'
  ));

drop policy if exists "rooms 관리자만 삭제" on rooms;
create policy "rooms 관리자만 삭제"
  on rooms for delete
  to authenticated
  using (exists (
    select 1 from profiles p where p.id = auth.uid() and p.role = 'admin'
  ));

-- profiles: 인증 사용자 전체 조회(예약자 이름 표시), 본인만 생성/수정, 관리자만 삭제
drop policy if exists "profiles 인증 사용자 전체 조회" on profiles;
create policy "profiles 인증 사용자 전체 조회"
  on profiles for select
  to authenticated
  using (true);

drop policy if exists "profiles 본인 행만 생성" on profiles;
create policy "profiles 본인 행만 생성"
  on profiles for insert
  to authenticated
  with check (id = auth.uid());

drop policy if exists "profiles 본인만 수정" on profiles;
create policy "profiles 본인만 수정"
  on profiles for update
  to authenticated
  using (id = auth.uid());

drop policy if exists "profiles 관리자만 삭제" on profiles;
create policy "profiles 관리자만 삭제"
  on profiles for delete
  to authenticated
  using (exists (
    select 1 from profiles p where p.id = auth.uid() and p.role = 'admin'
  ));

-- reservations: 전체 공개 조회(비로그인도 예약 현황 보드 조회 가능, PRD 4.2), 본인만 생성, 본인(또는 관리자)만 수정/삭제
drop policy if exists "인증 사용자 전체 조회" on reservations;
drop policy if exists "전체 공개 조회" on reservations;
create policy "전체 공개 조회"
  on reservations for select
  to anon, authenticated
  using (true);

drop policy if exists "본인 예약만 생성" on reservations;
create policy "본인 예약만 생성"
  on reservations for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "본인 예약만 수정" on reservations;
create policy "본인 예약만 수정"
  on reservations for update
  to authenticated
  using (user_id = auth.uid() or exists (
    select 1 from profiles p where p.id = auth.uid() and p.role = 'admin'
  ));

drop policy if exists "본인 예약만 삭제" on reservations;
create policy "본인 예약만 삭제"
  on reservations for delete
  to authenticated
  using (user_id = auth.uid() or exists (
    select 1 from profiles p where p.id = auth.uid() and p.role = 'admin'
  ));

-- ============================================================
-- 6. Realtime publication (예약 현황 보드 즉시 반영)
-- ============================================================
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'reservations'
  ) then
    alter publication supabase_realtime add table reservations;
  end if;
end $$;
