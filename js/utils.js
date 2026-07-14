// 날짜/시간/슬롯 관련 순수 유틸 함수 모음

window.coroomUtils = (function () {
  const cfg = window.COROOM_CONFIG;

  /** 'YYYY-MM-DD' 형식으로 로컬 날짜 문자열 반환 */
  function toDateKey(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  /** 'YYYY-MM-DD' -> Date (로컬 자정) */
  function fromDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function addDays(date, days) {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
  }

  function isPastDate(dateKey) {
    return dateKey < toDateKey(new Date());
  }

  function isToday(dateKey) {
    return dateKey === toDateKey(new Date());
  }

  /** 하루치 30분 슬롯 라벨 목록 ("09:00", "09:30", ...) */
  function buildSlots() {
    const slots = [];
    const totalMinutes = (cfg.BUSINESS_END_HOUR - cfg.BUSINESS_START_HOUR) * 60;
    for (let m = 0; m < totalMinutes; m += cfg.SLOT_MINUTES) {
      const hh = Math.floor(m / 60) + cfg.BUSINESS_START_HOUR;
      const mm = m % 60;
      slots.push(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`);
    }
    return slots;
  }

  /** dateKey + 'HH:MM' -> Date 객체 (로컬 타임존, KST 서버 환경 가정) */
  function combineDateAndTime(dateKey, hhmm) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const [hh, mm] = hhmm.split(':').map(Number);
    return new Date(y, m - 1, d, hh, mm, 0, 0);
  }

  /** 슬롯 라벨 문자열에 minutes를 더한 새 라벨 반환 */
  function addMinutesToSlot(hhmm, minutes) {
    const [hh, mm] = hhmm.split(':').map(Number);
    const total = hh * 60 + mm + minutes;
    const nhh = Math.floor(total / 60);
    const nmm = total % 60;
    return `${String(nhh).padStart(2, '0')}:${String(nmm).padStart(2, '0')}`;
  }

  function formatTimeRange(startAt, endAt) {
    const fmt = (d) =>
      `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `${fmt(new Date(startAt))} - ${fmt(new Date(endAt))}`;
  }

  function formatDateHeading(dateKey) {
    const d = fromDateKey(dateKey);
    const days = ['일', '월', '화', '수', '목', '금', '토'];
    return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${days[d.getDay()]})`;
  }

  /** 두 구간이 겹치는지 (반열림 [start, end)) */
  function rangesOverlap(aStart, aEnd, bStart, bEnd) {
    return aStart < bEnd && bStart < aEnd;
  }

  return {
    toDateKey,
    fromDateKey,
    addDays,
    isPastDate,
    isToday,
    buildSlots,
    combineDateAndTime,
    addMinutesToSlot,
    formatTimeRange,
    formatDateHeading,
    rangesOverlap,
  };
})();
