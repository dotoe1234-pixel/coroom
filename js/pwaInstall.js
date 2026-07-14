// PWA 설치: 서비스 워커 등록 + "홈 화면에 추가" 안내 배너 (모바일 전용)
// - Android/Chrome 계열: beforeinstallprompt를 가로채 커스텀 배너의 "설치" 버튼에서 실행
// - iOS Safari: beforeinstallprompt 미지원이므로 "공유 → 홈 화면에 추가" 안내만 표시
// - 이미 설치되어 standalone으로 실행 중이면 아무 것도 표시하지 않음

(function () {
  const DISMISS_KEY = 'coroom_install_banner_dismissed_until';
  const DISMISS_DAYS = 7;

  function isStandalone() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true // iOS Safari
    );
  }

  function isIOS() {
    return /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  }

  function isAndroid() {
    return /android/i.test(navigator.userAgent);
  }

  function isDismissedForNow() {
    const until = Number(localStorage.getItem(DISMISS_KEY) || 0);
    return Date.now() < until;
  }

  function dismiss() {
    const until = Date.now() + DISMISS_DAYS * 24 * 60 * 60 * 1000;
    localStorage.setItem(DISMISS_KEY, String(until));
    hideBanner();
  }

  function ensureBannerEl() {
    let el = document.getElementById('pwa-install-banner');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'pwa-install-banner';
    el.className = 'pwa-install-banner';
    el.style.display = 'none';
    document.body.appendChild(el);
    return el;
  }

  function hideBanner() {
    const el = document.getElementById('pwa-install-banner');
    if (el) el.style.display = 'none';
  }

  function showBanner(message, { showInstallButton } = {}) {
    const el = ensureBannerEl();
    el.innerHTML = `
      <span class="pwa-install-text">${message}</span>
      <span class="pwa-install-actions">
        ${showInstallButton ? '<button type="button" id="pwa-install-btn" class="btn-primary">설치</button>' : ''}
        <button type="button" id="pwa-install-dismiss-btn" class="btn-secondary">닫기</button>
      </span>
    `;
    el.style.display = 'flex';
    document.getElementById('pwa-install-dismiss-btn').addEventListener('click', dismiss);
    return el;
  }

  function initInstallBanner() {
    if (isStandalone() || isDismissedForNow()) return;
    if (!isIOS() && !isAndroid()) return; // 모바일에서만 안내

    let deferredPrompt = null;

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      showBanner('coroom을 홈 화면에 추가하고 앱처럼 사용해보세요.', { showInstallButton: true });
      const installBtn = document.getElementById('pwa-install-btn');
      if (installBtn) {
        installBtn.addEventListener('click', async () => {
          hideBanner();
          if (!deferredPrompt) return;
          deferredPrompt.prompt();
          await deferredPrompt.userChoice;
          deferredPrompt = null;
        });
      }
    });

    window.addEventListener('appinstalled', hideBanner);

    if (isIOS()) {
      // iOS는 beforeinstallprompt를 지원하지 않으므로 수동 안내만 표시
      showBanner(
        '하단 공유 버튼(<span aria-hidden="true">↑</span>)을 누른 뒤 "홈 화면에 추가"를 선택하면 앱처럼 설치할 수 있어요.'
      );
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('[coroom] 서비스 워커 등록 실패', err);
      });
    });
  }

  registerServiceWorker();
  initInstallBanner();
})();
