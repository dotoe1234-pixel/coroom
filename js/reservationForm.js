// 예약 생성/조회/수정/취소 모달 (PRD 2.2, 2.3, 2.4)

window.coroomReservationForm = (function () {
  const utils = window.coroomUtils;
  const auth = window.coroomAuth;

  let mode = null; // 'create' | 'view' | 'edit'
  let editingReservation = null;
  let context = null; // { roomId, dateKey, startSlot }

  function client() {
    return window.coroomSupabase;
  }

  function els() {
    return {
      backdrop: document.getElementById('modal-backdrop'),
      modal: document.getElementById('reservation-modal'),
      titleHeading: document.getElementById('modal-heading'),
      roomLabel: document.getElementById('modal-room-label'),
      titleInput: document.getElementById('modal-title-input'),
      startSelect: document.getElementById('modal-start-select'),
      endSelect: document.getElementById('modal-end-select'),
      reserverLabel: document.getElementById('modal-reserver-label'),
      memoInput: document.getElementById('modal-memo-input'),
      errorBox: document.getElementById('modal-error'),
      saveBtn: document.getElementById('modal-save-btn'),
      deleteBtn: document.getElementById('modal-delete-btn'),
      closeBtn: document.getElementById('modal-close-btn'),
      readOnlyNotice: document.getElementById('modal-readonly-notice'),
    };
  }

  function showError(msg) {
    const { errorBox } = els();
    errorBox.textContent = msg;
    errorBox.style.display = msg ? 'block' : 'none';
  }

  function populateTimeSelects(selectedStart, selectedEnd) {
    const { startSelect, endSelect } = els();
    const slots = utils.buildSlots();
    // 종료 슬롯 옵션은 시작 이후 시각들 + 영업 종료 시각까지 포함
    const endOptions = [...slots.slice(1), utils.addMinutesToSlot(slots[slots.length - 1], window.COROOM_CONFIG.SLOT_MINUTES)];

    startSelect.innerHTML = slots.map((s) => `<option value="${s}">${s}</option>`).join('');
    endSelect.innerHTML = endOptions.map((s) => `<option value="${s}">${s}</option>`).join('');

    startSelect.value = selectedStart;
    endSelect.value = selectedEnd;
  }

  function open() {
    els().backdrop.style.display = 'flex';
  }

  function close() {
    els().backdrop.style.display = 'none';
    showError('');
    mode = null;
    editingReservation = null;
    context = null;
  }

  function openCreate(roomId, dateKey, startSlot) {
    if (!auth.isLoggedIn()) {
      alert('예약을 생성하려면 먼저 로그인해주세요.');
      return;
    }
    mode = 'create';
    context = { roomId, dateKey };
    const room = window.coroomBoard.getState().rooms.find((r) => r.id === roomId);
    const defaultEnd = utils.addMinutesToSlot(startSlot, window.COROOM_CONFIG.SLOT_MINUTES);

    const { titleHeading, roomLabel, titleInput, reserverLabel, memoInput, saveBtn, deleteBtn, readOnlyNotice } = els();
    titleHeading.textContent = '새 예약';
    roomLabel.textContent = room ? room.name : '';
    titleInput.value = '';
    titleInput.disabled = false;
    memoInput.value = '';
    memoInput.disabled = false;
    reserverLabel.textContent = auth.getProfile()?.display_name || auth.getSession()?.user?.email || '';
    saveBtn.style.display = 'inline-block';
    saveBtn.textContent = '예약하기';
    deleteBtn.style.display = 'none';
    readOnlyNotice.style.display = 'none';

    populateTimeSelects(startSlot, defaultEnd);
    els().startSelect.disabled = false;
    els().endSelect.disabled = false;

    showError('');
    open();
  }

  function openView(reservation, dateIsReadOnly) {
    editingReservation = reservation;
    const owner = auth.isOwner(reservation) || auth.isAdmin();
    const canEdit = owner && !dateIsReadOnly;
    mode = canEdit ? 'edit' : 'view';

    const room = window.coroomBoard.getState().rooms.find((r) => r.id === reservation.room_id);
    const { titleHeading, roomLabel, titleInput, reserverLabel, memoInput, saveBtn, deleteBtn, readOnlyNotice, startSelect, endSelect } = els();

    titleHeading.textContent = canEdit ? '예약 수정' : '예약 상세';
    roomLabel.textContent = room ? room.name : '';
    titleInput.value = reservation.title;
    titleInput.disabled = !canEdit;
    memoInput.value = reservation.memo || '';
    memoInput.disabled = !canEdit;
    reserverLabel.textContent = reservation.reserver_name;

    const startLabel = fmt(reservation.start_at);
    const endLabel = fmt(reservation.end_at);
    populateTimeSelects(startLabel, endLabel);
    startSelect.disabled = !canEdit;
    endSelect.disabled = !canEdit;

    saveBtn.style.display = canEdit ? 'inline-block' : 'none';
    saveBtn.textContent = '수정 저장';
    deleteBtn.style.display = canEdit ? 'inline-block' : 'none';
    readOnlyNotice.style.display = canEdit ? 'none' : 'block';
    readOnlyNotice.textContent = dateIsReadOnly
      ? '지난 날짜의 예약은 조회만 가능합니다.'
      : '본인이 생성한 예약만 수정/취소할 수 있습니다.';

    context = { roomId: reservation.room_id, dateKey: window.coroomBoard.getState().dateKey };

    showError('');
    open();
  }

  function fmt(iso) {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  /** 저장 직전 서버측 겹침 재검증 (PRD 2.2, 2.4) - insert/update 전 선조회 */
  async function checkOverlap(roomId, startIso, endIso, excludeId) {
    let query = client()
      .from('reservations')
      .select('id')
      .eq('room_id', roomId)
      .lt('start_at', endIso)
      .gt('end_at', startIso);

    if (excludeId) {
      query = query.neq('id', excludeId);
    }
    const { data, error } = await query;
    if (error) {
      console.error('[coroom] 겹침 사전 검증 실패', error);
      return false; // 조회 자체가 실패하면 DB EXCLUDE 제약이 최종 방어선 역할
    }
    return (data || []).length > 0;
  }

  function isExclusionViolation(error) {
    if (!error) return false;
    return error.code === '23P01' || /exclu/i.test(error.message || '');
  }

  async function submit() {
    const { titleInput, startSelect, endSelect, memoInput, saveBtn } = els();
    const title = titleInput.value.trim();
    if (!title) {
      showError('회의 제목을 입력해주세요.');
      return;
    }
    if (startSelect.value >= endSelect.value) {
      showError('종료 시간은 시작 시간보다 늦어야 합니다.');
      return;
    }

    const dateKey = context.dateKey;
    const startAt = utils.combineDateAndTime(dateKey, startSelect.value);
    const endAt = utils.combineDateAndTime(dateKey, endSelect.value);
    const roomId = context.roomId;

    saveBtn.disabled = true;
    showError('');

    try {
      const excludeId = mode === 'edit' ? editingReservation.id : null;
      const overlapping = await checkOverlap(roomId, startAt.toISOString(), endAt.toISOString(), excludeId);
      if (overlapping) {
        showError('이미 예약된 시간입니다.');
        return;
      }

      if (mode === 'create') {
        const session = auth.getSession();
        const profile = auth.getProfile();
        const { error } = await client()
          .from('reservations')
          .insert({
            room_id: roomId,
            user_id: session.user.id,
            reserver_name: profile?.display_name || session.user.email,
            title,
            start_at: startAt.toISOString(),
            end_at: endAt.toISOString(),
            memo: memoInput.value.trim() || null,
          });
        if (error) {
          if (isExclusionViolation(error)) {
            showError('이미 예약된 시간입니다.');
          } else {
            showError('예약 생성에 실패했습니다: ' + error.message);
          }
          return;
        }
      } else if (mode === 'edit') {
        const { error } = await client()
          .from('reservations')
          .update({
            title,
            start_at: startAt.toISOString(),
            end_at: endAt.toISOString(),
            memo: memoInput.value.trim() || null,
          })
          .eq('id', editingReservation.id);
        if (error) {
          if (isExclusionViolation(error)) {
            showError('이미 예약된 시간입니다.');
          } else {
            showError('예약 수정에 실패했습니다: ' + error.message);
          }
          return;
        }
      }

      close();
      await window.coroomBoard.refresh();
    } finally {
      saveBtn.disabled = false;
    }
  }

  async function remove() {
    if (!editingReservation) return;
    if (!confirm('이 예약을 취소하시겠습니까?')) return;

    const { error } = await client().from('reservations').delete().eq('id', editingReservation.id);
    if (error) {
      showError('예약 취소에 실패했습니다: ' + error.message);
      return;
    }
    close();
    await window.coroomBoard.refresh();
  }

  function bindStaticEvents() {
    const { closeBtn, saveBtn, deleteBtn, backdrop } = els();
    closeBtn.addEventListener('click', close);
    saveBtn.addEventListener('click', submit);
    deleteBtn.addEventListener('click', remove);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) close();
    });
  }

  return { openCreate, openView, close, bindStaticEvents };
})();
