/**
 * pull-refresh —— 手机端下拉刷新
 * 职责：在滚动容器顶部提供下拉手势与状态提示（下拉刷新 / 松开刷新 / 刷新中）。
 * 入参：{
 *   scrollEl: HTMLElement,        // 需要 position:relative 的滚动容器
 *   onRefresh: () => Promise<void> | void,
 *   threshold?: number            // 触发阈值，默认 56
 * }
 * 返回：{ busy(value: boolean), destroy() }
 */
window.Proto = window.Proto || {};
(function (P) {
  'use strict';
  const h = P.dom.h;

  P.components = P.components || {};

  P.components.pullRefresh = function (options) {
    const opts = options || {};
    const scrollEl = opts.scrollEl;
    const threshold = opts.threshold || 56;

    const label = h('span', { class: 'pull__label' }, '下拉刷新');
    const indicator = h('div', { class: 'pull' }, [
      h('span', { class: 'pull__spinner' }),
      label
    ]);
    scrollEl.appendChild(indicator);

    let startY = 0;
    let delta = 0;
    let tracking = false;
    let busy = false;

    function show(px, text, isBusy) {
      indicator.style.height = px + 'px';
      indicator.classList.toggle('is-busy', !!isBusy);
      label.textContent = text;
    }

    function hide() {
      indicator.style.height = '0px';
      indicator.classList.remove('is-busy');
    }

    function onPointerDown(ev) {
      if (busy) return;
      if (scrollEl.scrollTop > 0) return;
      tracking = true;
      startY = ev.clientY;
      delta = 0;
    }

    function onPointerMove(ev) {
      if (!tracking || busy) return;
      const dy = ev.clientY - startY;
      if (dy <= 0) {
        delta = 0;
        hide();
        return;
      }
      delta = Math.min(dy * 0.6, threshold + 16);
      show(delta, delta >= threshold ? '松开刷新' : '下拉刷新', false);
    }

    function onPointerUp() {
      if (!tracking) return;
      tracking = false;
      if (delta >= threshold && !busy) {
        busy = true;
        show(34, '刷新中…', true);
        Promise.resolve(opts.onRefresh ? opts.onRefresh() : null).then(function () {
          busy = false;
          hide();
        }, function () {
          busy = false;
          hide();
        });
      } else {
        hide();
      }
      delta = 0;
    }

    scrollEl.addEventListener('pointerdown', onPointerDown);
    scrollEl.addEventListener('pointermove', onPointerMove);
    scrollEl.addEventListener('pointerup', onPointerUp);
    scrollEl.addEventListener('pointercancel', onPointerUp);

    return {
      busy: function (value) {
        busy = !!value;
        if (busy) show(34, '刷新中…', true);
        else hide();
      },
      destroy: function () {
        scrollEl.removeEventListener('pointerdown', onPointerDown);
        scrollEl.removeEventListener('pointermove', onPointerMove);
        scrollEl.removeEventListener('pointerup', onPointerUp);
        scrollEl.removeEventListener('pointercancel', onPointerUp);
        indicator.remove();
      }
    };
  };
})(window.Proto);