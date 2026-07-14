// 예약 현황 보드: 그리드 렌더링, 날짜/필터 상태, Realtime 구독 (PRD 2.1, 2.5, 2.6)

window.coroomBoard = (function () {
  const utils = window.coroomUtils;
  const cfg = window.COROOM_CONFIG;
  const auth = window.coroomAuth;
  const FILTER_STORAGE_KEY = 'coroom_room_filter_v1';

  const state = {
    dateKey: utils.toDateKey(new Date()),
    rooms: [],
    activeRoomIds: null, // null = 전체 표시, Set = 선택된 회의실만
    reservations: [], // 선택된 날짜에 걸치는 예약 목록
    slots: utils.buildSlots(),
    realtimeChannel: null,
  };

  function client() {
    return window.coroomSupabase;
  }

  // ---------- 데이터 로딩 ----------

  // 오프라인 대비: 마지막으로 성공한 조회 결과를 localStorage에 남겨, 네트워크 실패 시
  // 빈 화면 대신 "마지막으로 본 화면"을 그대로 보여준다 (PWA 오프라인 요구사항).
  const CACHE_ROOMS_KEY = 'coroom_cache_rooms_v1';
  const cacheReservationsKey = (dateKey) => `coroom_cache_reservations_v1_${dateKey}`;

  function readCache(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function writeCache(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 저장 공간 부족 등은 무시 - 캐시는 best-effort */
    }
  }

  async function loadRooms() {
    try {
      const { data, error } = await client()
        .from('rooms')
        .select('id, room_no, name, capacity, location, is_active')
        .eq('is_active', true)
        .order('room_no', { ascending: true });
      if (error) throw error;
      state.rooms = data || [];
      writeCache(CACHE_ROOMS_KEY, state.rooms);
    } catch (err) {
      // 오프라인 등으로 fetch 자체가 reject되는 경우도 포함해 캐시로 대체
      console.error('[coroom] 회의실 목록 조회 실패 - 캐시된 마지막 목록으로 대체', err);
      state.rooms = readCache(CACHE_ROOMS_KEY) || [];
    }
    restoreRoomFilter();
  }

  async function loadReservationsForDate(dateKey) {
    const dayStart = utils.combineDateAndTime(dateKey, '00:00');
    const dayEnd = utils.addDays(dayStart, 1);

    try {
      const { data, error } = await client()
        .from('reservations')
        .select('id, room_id, user_id, reserver_name, title, start_at, end_at, memo')
        .lt('start_at', dayEnd.toISOString())
        .gt('end_at', dayStart.toISOString())
        .order('start_at', { ascending: true });
      if (error) throw error;
      state.reservations = data || [];
      writeCache(cacheReservationsKey(dateKey), state.reservations);
    } catch (err) {
      console.error('[coroom] 예약 목록 조회 실패 - 캐시된 마지막 화면으로 대체', err);
      state.reservations = readCache(cacheReservationsKey(dateKey)) || [];
    }
  }

  // ---------- 회의실 필터 (PRD 2.6, 세션 내 상태 유지) ----------

  function restoreRoomFilter() {
    try {
      const raw = sessionStorage.getItem(FILTER_STORAGE_KEY);
      if (raw) {
        const ids = JSON.parse(raw);
        state.activeRoomIds = new Set(ids);
        return;
      }
    } catch (e) {
      /* ignore malformed storage */
    }
    state.activeRoomIds = null; // 기본: 전체 표시
  }

  function persistRoomFilter() {
    if (state.activeRoomIds === null) {
      sessionStorage.removeItem(FILTER_STORAGE_KEY);
    } else {
      sessionStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify([...state.activeRoomIds]));
    }
  }

  function toggleRoomFilter(roomId, checked) {
    if (state.activeRoomIds === null) {
      // 전체 표시 상태에서 하나를 끄면 "나머지 전체"로 명시적 집합 전환
      state.activeRoomIds = new Set(state.rooms.map((r) => r.id));
    }
    if (checked) {
      state.activeRoomIds.add(roomId);
    } else {
      state.activeRoomIds.delete(roomId);
    }
    if (state.activeRoomIds.size === state.rooms.length) {
      state.activeRoomIds = null;
    }
    persistRoomFilter();
    render();
  }

  function visibleRooms() {
    if (state.activeRoomIds === null) return state.rooms;
    return state.rooms.filter((r) => state.activeRoomIds.has(r.id));
  }

  function isRoomVisible(roomId) {
    return state.activeRoomIds === null || state.activeRoomIds.has(roomId);
  }

  // ---------- 날짜 내비게이션 (PRD 2.5) ----------

  function setDate(dateKey) {
    state.dateKey = dateKey;
    return refresh();
  }

  function shiftDate(days) {
    const next = utils.addDays(utils.fromDateKey(state.dateKey), days);
    return setDate(utils.toDateKey(next));
  }

  function isReadOnlyDate() {
    return utils.isPastDate(state.dateKey);
  }

  // ---------- 셀 상태 계산 ----------

  function reservationStatus(res) {
    const now = new Date();
    const start = new Date(res.start_at);
    const end = new Date(res.end_at);
    if (now >= end) return 'ended';
    if (now >= start && now < end) return 'in-progress';
    return 'upcoming';
  }

  /** roomId -> Map(slotIndex -> {reservation, span} | 'occupied-continuation' | null) */
  function buildOccupancyMap() {
    const map = new Map();
    for (const room of state.rooms) {
      map.set(room.id, new Array(state.slots.length).fill(null));
    }

    const dayStart = utils.combineDateAndTime(state.dateKey, state.slots[0]);
    const slotMs = cfg.SLOT_MINUTES * 60 * 1000;

    for (const res of state.reservations) {
      const arr = map.get(res.room_id);
      if (!arr) continue; // 비활성 회의실 등
      const start = new Date(res.start_at);
      const end = new Date(res.end_at);

      let startIdx = Math.round((start - dayStart) / slotMs);
      let endIdx = Math.round((end - dayStart) / slotMs);
      startIdx = Math.max(startIdx, 0);
      endIdx = Math.min(endIdx, state.slots.length);
      if (endIdx <= startIdx) continue; // 표시 시간대 밖 예약

      const span = endIdx - startIdx;
      arr[startIdx] = { reservation: res, span, status: reservationStatus(res) };
      for (let i = startIdx + 1; i < endIdx; i++) {
        arr[i] = 'continuation';
      }
    }
    return map;
  }

  // ---------- 렌더링 ----------

  function render() {
    const container = document.getElementById('board-grid');
    if (!container) return;

    renderRoomFilterUI();
    document.getElementById('board-date-heading').textContent = utils.formatDateHeading(state.dateKey);

    const rooms = visibleRooms();
    const occ = buildOccupancyMap();
    const readOnly = isReadOnlyDate();

    const table = document.createElement('table');
    table.className = 'board-table';

    // thead
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    headRow.appendChild(el('th', 'time-col-header', '시간'));
    rooms.forEach((room) => {
      const th = el('th', 'room-col-header', `${room.name}`);
      th.title = `수용인원 ${room.capacity}명${room.location ? ' · ' + room.location : ''}`;
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    // tbody
    const tbody = document.createElement('tbody');
    state.slots.forEach((slotLabel, slotIdx) => {
      const tr = document.createElement('tr');
      tr.appendChild(el('th', 'time-col', slotLabel));

      rooms.forEach((room) => {
        const arr = occ.get(room.id) || [];
        const cellInfo = arr[slotIdx];

        if (cellInfo === 'continuation') {
          return; // rowspan으로 이미 렌더링됨, 이 셀 skip
        }

        if (cellInfo && cellInfo.reservation) {
          const td = document.createElement('td');
          td.rowSpan = cellInfo.span;
          const res = cellInfo.reservation;
          const ownerClass = auth && auth.isOwner(res) ? 'slot-mine' : 'slot-other';
          td.className = `slot-cell slot-booked status-${cellInfo.status} ${ownerClass}`;
          td.innerHTML = `<div class="slot-title">${escapeHtml(res.title)}</div><div class="slot-reserver">${escapeHtml(res.reserver_name)}</div>`;
          td.addEventListener('click', () => window.coroomReservationForm.openView(res, readOnly));
          tr.appendChild(td);
          return;
        }

        // 빈 슬롯
        const td = document.createElement('td');
        td.className = 'slot-cell slot-empty' + (readOnly ? ' slot-disabled' : '');
        if (!readOnly) {
          td.addEventListener('click', () =>
            window.coroomReservationForm.openCreate(room.id, state.dateKey, slotLabel)
          );
        }
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    container.innerHTML = '';
    container.appendChild(table);
  }

  function renderRoomFilterUI() {
    const container = document.getElementById('room-filter');
    if (!container || container.dataset.rendered === String(state.rooms.length)) {
      // 회의실 목록이 바뀌지 않았으면 체크 상태만 갱신
      if (container) {
        container.querySelectorAll('input[type=checkbox]').forEach((cb) => {
          cb.checked = isRoomVisible(cb.value);
        });
      }
      return;
    }
    if (!container) return;
    container.innerHTML = '';
    state.rooms.forEach((room) => {
      const label = document.createElement('label');
      label.className = 'room-filter-item';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = room.id;
      cb.checked = isRoomVisible(room.id);
      cb.addEventListener('change', (e) => toggleRoomFilter(room.id, e.target.checked));
      label.appendChild(cb);
      label.appendChild(document.createTextNode(' ' + room.name));
      container.appendChild(label);
    });
    container.dataset.rendered = String(state.rooms.length);
  }

  function el(tag, className, text) {
    const e = document.createElement(tag);
    e.className = className;
    e.textContent = text;
    return e;
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str ?? '';
    return div.innerHTML;
  }

  // ---------- Realtime 구독 (PRD 2.1, 4.2) ----------

  function subscribeRealtime() {
    if (state.realtimeChannel) {
      client().removeChannel(state.realtimeChannel);
    }
    state.realtimeChannel = client()
      .channel('reservations-board')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'reservations' },
        async () => {
          // 단순하고 안전한 전략: 변경 이벤트 수신 시 현재 선택 날짜 데이터를 재조회
          await loadReservationsForDate(state.dateKey);
          render();
        }
      )
      .subscribe();
  }

  // ---------- 공개 API ----------

  async function refresh() {
    await loadReservationsForDate(state.dateKey);
    render();
  }

  async function init() {
    await loadRooms();
    await loadReservationsForDate(state.dateKey);
    render();
    subscribeRealtime();
  }

  function getState() {
    return state;
  }

  return {
    init,
    refresh,
    setDate,
    shiftDate,
    getState,
    isReadOnlyDate,
  };
})();
