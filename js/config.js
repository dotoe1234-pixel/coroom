// coroom 클라이언트 설정 placeholder
//
// 실제 Supabase 프로젝트 URL / anon key는 이 파일에 하드코딩하지 않습니다.
// Service Integrator(운영 담당)가 실제 값을 제공하면 아래 두 값만 채워 넣으세요.
// anon key는 RLS로 보호되는 공개 클라이언트 키이므로 커밋 자체는 가능하지만,
// 프로젝트 정책상 실제 값 채우기 전까지는 placeholder를 유지합니다.
//
// 로컬에서 실제 값으로 테스트하고 싶다면 이 파일을 직접 고치는 대신
// js/config.local.js 를 만들어 window.__COROOM_CONFIG_OVERRIDE__ 를 정의하세요.
// (config.local.js는 .gitignore에 의해 커밋되지 않습니다)

window.COROOM_CONFIG = Object.assign(
  {
    SUPABASE_URL: 'https://rthiiqhpxwvjnqrlrhmk.supabase.co',
    SUPABASE_ANON_KEY: 'sb_publishable_I4Zz1akgh-ft_5Dil0DvXg_SerDC4yb',

    // 예약 가능 시간대 (PRD 2.1 / 4.2)
    BUSINESS_START_HOUR: 9,
    BUSINESS_END_HOUR: 18,
    SLOT_MINUTES: 30,

    // (선택) 사내 이메일 도메인 힌트 - RLS가 실제 보안 경계이며, 이 값은 UX 안내용
    ALLOWED_EMAIL_DOMAIN: null,
  },
  window.__COROOM_CONFIG_OVERRIDE__ || {}
);
