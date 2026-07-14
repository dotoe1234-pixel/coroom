// Supabase 클라이언트 초기화 (전역 UMD 번들 사용, 빌드 파이프라인 없음 - PRD 4.1)
// index.html에서 https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2 UMD 스크립트를
// 이 파일보다 먼저 로드해야 window.supabase.createClient 를 사용할 수 있습니다.

(function () {
  const cfg = window.COROOM_CONFIG;

  if (!cfg || !cfg.SUPABASE_URL || cfg.SUPABASE_URL.includes('YOUR-PROJECT-REF')) {
    console.warn(
      '[coroom] Supabase 설정이 아직 placeholder입니다. js/config.js 또는 js/config.local.js 에 ' +
        '실제 SUPABASE_URL / SUPABASE_ANON_KEY 를 채워주세요.'
    );
  }

  window.coroomSupabase = window.supabase.createClient(
    cfg.SUPABASE_URL,
    cfg.SUPABASE_ANON_KEY,
    {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    }
  );
})();
