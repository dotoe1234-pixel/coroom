// 인증 (Supabase Auth: 이메일/비밀번호 로그인) - PRD 4.2 인증 및 권한

window.coroomAuth = (function () {
  const client = () => window.coroomSupabase;

  let currentSession = null;
  let currentProfile = null;
  const listeners = [];

  function onChange(fn) {
    listeners.push(fn);
  }

  function notify() {
    listeners.forEach((fn) => fn({ session: currentSession, profile: currentProfile }));
  }

  async function loadProfile(userId) {
    if (!userId) {
      currentProfile = null;
      return;
    }
    const { data, error } = await client()
      .from('profiles')
      .select('id, display_name, email, department, role')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
      console.error('[coroom] 프로필 조회 실패', error);
      currentProfile = null;
      return;
    }
    currentProfile = data;
  }

  async function init() {
    const { data } = await client().auth.getSession();
    currentSession = data.session;
    await loadProfile(currentSession?.user?.id);
    notify();

    client().auth.onAuthStateChange(async (_event, session) => {
      currentSession = session;
      await loadProfile(session?.user?.id);
      notify();
    });
  }

  function checkAllowedDomain(email) {
    const cfg = window.COROOM_CONFIG;
    if (cfg.ALLOWED_EMAIL_DOMAIN && !email.endsWith('@' + cfg.ALLOWED_EMAIL_DOMAIN)) {
      return { error: { message: `사내 이메일(@${cfg.ALLOWED_EMAIL_DOMAIN})만 사용할 수 있습니다.` } };
    }
    return null;
  }

  async function signInWithPassword(email, password) {
    const domainError = checkAllowedDomain(email);
    if (domainError) return domainError;
    return client().auth.signInWithPassword({ email, password });
  }

  async function signUpWithPassword(email, password, displayName) {
    const domainError = checkAllowedDomain(email);
    if (domainError) return domainError;
    return client().auth.signUp({
      email,
      password,
      options: { data: { display_name: displayName || undefined } },
    });
  }

  async function signOut() {
    await client().auth.signOut();
  }

  function getSession() {
    return currentSession;
  }

  function getProfile() {
    return currentProfile;
  }

  function isLoggedIn() {
    return !!currentSession;
  }

  function isOwner(reservation) {
    return !!currentSession && reservation.user_id === currentSession.user.id;
  }

  function isAdmin() {
    return currentProfile?.role === 'admin';
  }

  return {
    init,
    onChange,
    signInWithPassword,
    signUpWithPassword,
    signOut,
    getSession,
    getProfile,
    isLoggedIn,
    isOwner,
    isAdmin,
  };
})();
