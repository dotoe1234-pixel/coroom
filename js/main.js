// 앱 부트스트랩: 인증 UI, 날짜 내비게이션 바인딩, 보드/모달 초기화

(async function () {
  const auth = window.coroomAuth;
  const board = window.coroomBoard;
  const utils = window.coroomUtils;

  function renderAuthUI() {
    const loggedIn = auth.isLoggedIn();
    document.getElementById('auth-logged-out').style.display = loggedIn ? 'none' : 'flex';
    document.getElementById('auth-logged-in').style.display = loggedIn ? 'flex' : 'none';
    if (loggedIn) {
      const profile = auth.getProfile();
      document.getElementById('auth-user-label').textContent =
        profile?.display_name || auth.getSession().user.email;
    }
  }

  function renderReadOnlyBanner() {
    const banner = document.getElementById('readonly-banner');
    banner.style.display = board.isReadOnlyDate() ? 'block' : 'none';
  }

  function bindDateNav() {
    const dateInput = document.getElementById('date-picker');
    dateInput.value = board.getState().dateKey;

    dateInput.addEventListener('change', async () => {
      await board.setDate(dateInput.value);
      renderReadOnlyBanner();
    });

    document.getElementById('prev-day-btn').addEventListener('click', async () => {
      await board.shiftDate(-1);
      dateInput.value = board.getState().dateKey;
      renderReadOnlyBanner();
    });

    document.getElementById('next-day-btn').addEventListener('click', async () => {
      await board.shiftDate(1);
      dateInput.value = board.getState().dateKey;
      renderReadOnlyBanner();
    });

    document.getElementById('today-btn').addEventListener('click', async () => {
      await board.setDate(utils.toDateKey(new Date()));
      dateInput.value = board.getState().dateKey;
      renderReadOnlyBanner();
    });
  }

  function bindAuthUI() {
    const form = document.getElementById('login-form');
    const nameInput = document.getElementById('login-name-input');
    const submitBtn = document.getElementById('login-submit-btn');
    const toggleBtn = document.getElementById('signup-toggle-btn');
    const statusEl = document.getElementById('login-status');

    function setMode(mode) {
      form.dataset.mode = mode;
      const isSignup = mode === 'signup';
      nameInput.style.display = isSignup ? '' : 'none';
      nameInput.required = isSignup;
      submitBtn.textContent = isSignup ? '회원가입' : '로그인';
      toggleBtn.textContent = isSignup ? '이미 계정이 있으신가요? 로그인' : '계정이 없으신가요? 회원가입';
      statusEl.textContent = '';
    }

    toggleBtn.addEventListener('click', () => {
      setMode(form.dataset.mode === 'signup' ? 'signin' : 'signup');
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('login-email-input').value.trim();
      const password = document.getElementById('login-password-input').value;
      if (!email || !password) return;

      if (form.dataset.mode === 'signup') {
        const displayName = nameInput.value.trim();
        statusEl.textContent = '회원가입 처리 중...';
        const { data, error } = await auth.signUpWithPassword(email, password, displayName);
        if (error) {
          statusEl.textContent = '오류: ' + error.message;
        } else if (data?.session) {
          statusEl.textContent = '';
        } else {
          statusEl.textContent = '가입 확인 메일을 보냈습니다. 메일함에서 확인 후 로그인해주세요.';
          setMode('signin');
        }
      } else {
        statusEl.textContent = '로그인 중...';
        const { error } = await auth.signInWithPassword(email, password);
        statusEl.textContent = error ? '오류: ' + error.message : '';
      }
    });

    document.getElementById('logout-btn').addEventListener('click', async () => {
      await auth.signOut();
    });
  }

  auth.onChange(renderAuthUI);

  bindAuthUI();
  bindDateNav();
  window.coroomReservationForm.bindStaticEvents();

  await auth.init();
  await board.init();
  renderReadOnlyBanner();
})();
