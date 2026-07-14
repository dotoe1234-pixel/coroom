#!/usr/bin/env python3
"""
scripts/migrate-xlsx.py

1회성 엑셀 -> Supabase 마이그레이션 스크립트 (PRD 2.7, 3.7 참조).
운영 앱 코드(index.html/js/*)와는 완전히 분리된 1회성 도구입니다.

입력: meetingroom_reservations.xlsx
  - sheet "회의실목록" : 회의실번호, 회의실명, 수용인원, 층, 보유장비, 비고
  - sheet "예약현황"   : 예약번호, 회의실번호, 예약자, 부서, 회의제목,
                          예약일자, 시작시간, 종료시간, 상태

매핑 규칙 (PRD 3.7):
  - 회의실번호       -> rooms.room_no 로 조회하여 reservations.room_id 로 변환
                        (rooms 테이블은 0001_init.sql 시드 데이터로 이미 존재해야 함)
  - 예약자           -> reservations.reserver_name (항상 텍스트 그대로 보존)
  - 예약자 계정 매칭 -> profiles.display_name 이 정확히 일치하면 reservations.user_id 로 연결.
                        일치하는 프로필이 없으면 --system-user-id 로 지정한 시스템 계정에 귀속시킵니다.
                        (reservations.user_id 는 NOT NULL 제약이므로 null 저장 불가 - PRD 3.4)
  - 예약일자+시작/종료시각 -> Asia/Seoul 타임존 기준으로 결합해 timestamptz(UTC)로 변환
  - 부서/예약번호     -> reservations.memo 에 "부서: X | 예약번호: Y" 형태로 보존
                        (스키마에 별도 컬럼이 없어 memo 필드로 보존하기로 결정)
  - 상태 == '취소'    -> 마이그레이션 대상에서 제외 (활성 예약이 아니므로 행 자체를 생성하지 않음)
  - 상태 == '확정' 이외 값 -> 알 수 없는 상태로 간주, 실패 로그에 기록하고 건너뜀

겹침 검증:
  - DB의 EXCLUDE 제약(reservations_no_overlap)이 최종 방어선입니다.
  - 각 행을 개별 insert 시도하며, exclusion_violation(23P01) 발생 시 "겹침 로그"에 기록하고
    다음 행으로 진행합니다 (전체 배치를 중단하지 않음).

실행 예:
    pip install -r scripts/requirements.txt
    set SUPABASE_URL=https://xxxx.supabase.co         (PowerShell: $env:SUPABASE_URL=...)
    set SUPABASE_SERVICE_ROLE_KEY=xxxx                (RLS를 우회해야 하므로 anon key 아님)
    python scripts/migrate-xlsx.py --xlsx ../meetingroom_reservations.xlsx --system-user-id <uuid>
    python scripts/migrate-xlsx.py --dry-run           (DB에 쓰지 않고 매핑/검증만 수행)

주의:
  - SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 는 이 스크립트에 하드코딩하지 않습니다.
    반드시 환경변수로 주입하세요. 이 값이 담긴 .env 등은 커밋하지 않습니다.
"""

import argparse
import csv
import os
import sys
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

try:
    import openpyxl
except ImportError:
    print("openpyxl이 설치되어 있지 않습니다. pip install -r scripts/requirements.txt 를 실행하세요.")
    sys.exit(1)

SEOUL_TZ = ZoneInfo("Asia/Seoul")

ROOMS_SHEET = "회의실목록"
RESERVATIONS_SHEET = "예약현황"

ROOMS_HEADERS = ["회의실번호", "회의실명", "수용인원", "층", "보유장비", "비고"]
RESV_HEADERS = ["예약번호", "회의실번호", "예약자", "부서", "회의제목", "예약일자", "시작시간", "종료시간", "상태"]

STATUS_CONFIRMED = "확정"
STATUS_CANCELLED = "취소"


@dataclass
class MigrationResult:
    total_rows: int = 0
    skipped_cancelled: int = 0
    skipped_unknown_status: int = 0
    skipped_no_profile_match: int = 0
    succeeded: int = 0
    overlap_conflicts: list = field(default_factory=list)
    other_failures: list = field(default_factory=list)


def parse_args():
    parser = argparse.ArgumentParser(description="meetingroom_reservations.xlsx -> Supabase 마이그레이션")
    parser.add_argument(
        "--xlsx",
        default=str(Path(__file__).resolve().parent.parent / "meetingroom_reservations.xlsx"),
        help="입력 xlsx 파일 경로 (기본: 저장소 루트의 meetingroom_reservations.xlsx)",
    )
    parser.add_argument(
        "--system-user-id",
        default=os.environ.get("MIGRATION_SYSTEM_USER_ID"),
        help="예약자 이름이 profiles.display_name 과 매칭되지 않을 때 귀속시킬 profiles.id (uuid). "
        "환경변수 MIGRATION_SYSTEM_USER_ID 로도 지정 가능",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="DB에 실제로 쓰지 않고 파싱/매핑/검증 결과만 출력합니다.",
    )
    parser.add_argument(
        "--output-dir",
        default=str(Path(__file__).resolve().parent / "migration-output"),
        help="겹침/실패 로그 CSV를 저장할 디렉터리",
    )
    return parser.parse_args()


def read_sheet_rows(ws, expected_headers, sheet_label):
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        raise ValueError(f"'{sheet_label}' 시트에 데이터가 없습니다.")
    header = [str(h).strip() if h is not None else "" for h in rows[0]]
    if header[: len(expected_headers)] != expected_headers:
        print(f"[경고] '{sheet_label}' 시트 헤더가 예상과 다릅니다.")
        print(f"  예상: {expected_headers}")
        print(f"  실제: {header}")
    data_rows = []
    for raw in rows[1:]:
        if raw is None or all(v is None for v in raw):
            continue
        record = dict(zip(header, raw))
        data_rows.append(record)
    return data_rows


def normalize_time_value(value):
    """openpyxl이 datetime.time 또는 문자열("09:00")로 반환하는 두 경우 모두 처리"""
    if value is None:
        return None
    if hasattr(value, "hour"):  # datetime.time / datetime.datetime
        return value.hour, value.minute
    s = str(value).strip()
    hh, mm = s.split(":")[:2]
    return int(hh), int(mm)


def normalize_date_value(value):
    if value is None:
        return None
    if hasattr(value, "year"):  # datetime.date / datetime.datetime
        return value.year, value.month, value.day
    s = str(value).strip()
    y, m, d = s.split("-")[:3]
    return int(y), int(m), int(d)


def to_seoul_datetime(date_value, time_value):
    y, m, d = normalize_date_value(date_value)
    hh, mm = normalize_time_value(time_value)
    return datetime(y, m, d, hh, mm, tzinfo=SEOUL_TZ)


def load_room_map(client):
    """rooms.room_no -> rooms.id 매핑 조회 (rooms 테이블은 0001_init.sql 로 미리 시드되어 있어야 함)"""
    resp = client.table("rooms").select("id, room_no").execute()
    return {int(row["room_no"]): row["id"] for row in resp.data}


def load_profile_name_map(client):
    """profiles.display_name -> profiles.id 매핑 (정확 일치 매칭용)"""
    resp = client.table("profiles").select("id, display_name").execute()
    mapping = {}
    for row in resp.data:
        mapping.setdefault(row["display_name"], row["id"])
    return mapping


def is_exclusion_violation(exc):
    msg = str(exc)
    return "23P01" in msg or "exclu" in msg.lower()


def write_csv(path, rows, fieldnames):
    if not rows:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def main():
    args = parse_args()
    xlsx_path = Path(args.xlsx)
    if not xlsx_path.exists():
        print(f"[오류] xlsx 파일을 찾을 수 없습니다: {xlsx_path}")
        sys.exit(1)

    wb = openpyxl.load_workbook(xlsx_path, data_only=True)
    if ROOMS_SHEET not in wb.sheetnames or RESERVATIONS_SHEET not in wb.sheetnames:
        print(f"[오류] 예상 시트명을 찾을 수 없습니다. 실제 시트: {wb.sheetnames}")
        sys.exit(1)

    reservation_rows = read_sheet_rows(wb[RESERVATIONS_SHEET], RESV_HEADERS, RESERVATIONS_SHEET)

    result = MigrationResult(total_rows=len(reservation_rows))

    client = None
    room_map = {}
    profile_map = {}

    if not args.dry_run:
        supabase_url = os.environ.get("SUPABASE_URL")
        service_key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        if not supabase_url or not service_key:
            print(
                "[오류] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 환경변수가 설정되지 않았습니다.\n"
                "       실제 값을 코드에 하드코딩하지 말고 환경변수로 주입하세요.\n"
                "       (검증만 하려면 --dry-run 옵션을 사용하세요)"
            )
            sys.exit(1)
        try:
            from supabase import create_client
        except ImportError:
            print("supabase 패키지가 설치되어 있지 않습니다. pip install -r scripts/requirements.txt 를 실행하세요.")
            sys.exit(1)

        client = create_client(supabase_url, service_key)
        room_map = load_room_map(client)
        profile_map = load_profile_name_map(client)
    else:
        # dry-run: 엑셀의 회의실목록 시트에서 room_no만 뽑아 정합성 체크용으로 사용
        room_rows = read_sheet_rows(wb[ROOMS_SHEET], ROOMS_HEADERS, ROOMS_SHEET)
        room_map = {int(r["회의실번호"]): f"(dry-run placeholder for room_no={r['회의실번호']})" for r in room_rows}

    for row in reservation_rows:
        resv_no = row.get("예약번호")
        room_no = row.get("회의실번호")
        reserver = row.get("예약자")
        department = row.get("부서")
        title = (row.get("회의제목") or "").strip() if row.get("회의제목") else ""
        status = (row.get("상태") or "").strip()

        if status == STATUS_CANCELLED:
            result.skipped_cancelled += 1
            continue
        if status != STATUS_CONFIRMED:
            result.skipped_unknown_status += 1
            result.other_failures.append(
                {"예약번호": resv_no, "사유": f"알 수 없는 상태값: '{status}'"}
            )
            continue

        try:
            room_no_int = int(room_no)
        except (TypeError, ValueError):
            result.other_failures.append({"예약번호": resv_no, "사유": f"회의실번호 파싱 실패: {room_no}"})
            continue

        room_id = room_map.get(room_no_int)
        if room_id is None:
            result.other_failures.append(
                {"예약번호": resv_no, "사유": f"rooms.room_no={room_no_int} 매핑을 찾을 수 없음"}
            )
            continue

        try:
            start_dt = to_seoul_datetime(row.get("예약일자"), row.get("시작시간"))
            end_dt = to_seoul_datetime(row.get("예약일자"), row.get("종료시간"))
        except Exception as e:
            result.other_failures.append({"예약번호": resv_no, "사유": f"일시 변환 실패: {e}"})
            continue

        if end_dt <= start_dt:
            result.other_failures.append(
                {"예약번호": resv_no, "사유": f"종료시각이 시작시각보다 빠르거나 같음 ({start_dt} ~ {end_dt})"}
            )
            continue

        user_id = profile_map.get(reserver)
        if user_id is None:
            if args.system_user_id:
                user_id = args.system_user_id
            else:
                result.skipped_no_profile_match += 1
                result.other_failures.append(
                    {
                        "예약번호": resv_no,
                        "사유": f"'{reserver}' 이름과 매칭되는 profiles가 없고 --system-user-id 미지정",
                    }
                )
                continue

        memo_parts = []
        if department:
            memo_parts.append(f"부서: {department}")
        if resv_no:
            memo_parts.append(f"예약번호: {resv_no}")
        memo = " | ".join(memo_parts) if memo_parts else None

        payload = {
            "room_id": room_id,
            "user_id": user_id,
            "reserver_name": reserver or "미상",
            "title": title or "제목 없음",
            "start_at": start_dt.isoformat(),
            "end_at": end_dt.isoformat(),
            "memo": memo,
        }

        if args.dry_run:
            result.succeeded += 1
            continue

        try:
            client.table("reservations").insert(payload).execute()
            result.succeeded += 1
        except Exception as e:
            if is_exclusion_violation(e):
                result.overlap_conflicts.append(
                    {
                        "예약번호": resv_no,
                        "회의실번호": room_no_int,
                        "시작": start_dt.isoformat(),
                        "종료": end_dt.isoformat(),
                        "사유": "기존 예약과 시간 겹침 (EXCLUDE 제약 위반)",
                    }
                )
            else:
                result.other_failures.append({"예약번호": resv_no, "사유": f"insert 실패: {e}"})

    output_dir = Path(args.output_dir)
    write_csv(
        output_dir / "overlap-conflicts.csv",
        result.overlap_conflicts,
        ["예약번호", "회의실번호", "시작", "종료", "사유"],
    )
    write_csv(output_dir / "other-failures.csv", result.other_failures, ["예약번호", "사유"])

    print("=" * 50)
    print(f"마이그레이션 {'(DRY-RUN)' if args.dry_run else ''} 결과 요약")
    print("=" * 50)
    print(f"총 원본 행 수           : {result.total_rows}")
    print(f"취소 상태(제외)          : {result.skipped_cancelled}")
    print(f"알 수 없는 상태(제외)    : {result.skipped_unknown_status}")
    print(f"프로필 미매칭(제외)      : {result.skipped_no_profile_match}")
    print(f"성공(적재 대상 포함)     : {result.succeeded}")
    print(f"겹침 충돌 건수           : {len(result.overlap_conflicts)}")
    print(f"기타 실패 건수           : {len(result.other_failures)}")
    if result.overlap_conflicts or result.other_failures:
        print(f"상세 로그 -> {output_dir}")
    print("=" * 50)


if __name__ == "__main__":
    main()
