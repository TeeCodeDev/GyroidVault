/* ─── Photo Gallery & Video Lightbox Module (Issues #92 & #46) ──────────── */
const Lightbox = {
  items: [],
  index: 0,
  _keyHandler: null,

  open(items = [], startIndex = 0) {
    if (!Array.isArray(items) || items.length === 0) return;
    this.items = items;
    this.index = Math.max(0, Math.min(startIndex, items.length - 1));
    this.render();
  },

  openVideo(url, title = 'Video Preview') {
    this.close();
    const overlay = document.createElement('div');
    overlay.id = 'gv-lightbox-overlay';
    overlay.className = 'lightbox-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) this.close(); };

    const safeTitle = typeof UI !== 'undefined' ? UI.escapeHtml(title) : title;
    const safeUrl = typeof UI !== 'undefined' ? UI.safeUrl(url) : url;
    overlay.innerHTML = `
      <div class="lightbox-dialog">
        <div class="lightbox-header">
          <span class="lightbox-title">${safeTitle}</span>
          <button type="button" class="lightbox-close" onclick="Lightbox.close()" aria-label="Close">&times;</button>
        </div>
        <div class="lightbox-media">
          <video controls autoplay playsinline style="max-width:90vw;max-height:80vh;border-radius:8px;background:#000">
            <source src="${safeUrl}" type="video/mp4">
          </video>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    this._bindKeys(false);
  },

  render() {
    this.close();
    const current = this.items[this.index];
    if (!current) return;

    const overlay = document.createElement('div');
    overlay.id = 'gv-lightbox-overlay';
    overlay.className = 'lightbox-overlay';
    overlay.onclick = (e) => { if (e.target === overlay) this.close(); };

    const safeName = typeof UI !== 'undefined' ? UI.escapeHtml(current.name || '') : (current.name || '');
    const safeUrl = typeof UI !== 'undefined' ? UI.safeUrl(current.url) : current.url;
    const hasNav = this.items.length > 1;

    overlay.innerHTML = `
      <div class="lightbox-dialog">
        <div class="lightbox-header">
          <span class="lightbox-title">${safeName} (${this.index + 1} / ${this.items.length})</span>
          <button type="button" class="lightbox-close" onclick="Lightbox.close()" aria-label="Close">&times;</button>
        </div>
        <div class="lightbox-media">
          ${hasNav ? `<button type="button" class="lightbox-nav lightbox-prev" onclick="Lightbox.prev()" aria-label="Previous">&#8249;</button>` : ''}
          <img src="${safeUrl}" alt="${safeName}" class="lightbox-img">
          ${hasNav ? `<button type="button" class="lightbox-nav lightbox-next" onclick="Lightbox.next()" aria-label="Next">&#8250;</button>` : ''}
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    this._bindKeys(hasNav);
  },

  prev() {
    if (this.items.length <= 1) return;
    this.index = (this.index - 1 + this.items.length) % this.items.length;
    this.render();
  },

  next() {
    if (this.items.length <= 1) return;
    this.index = (this.index + 1) % this.items.length;
    this.render();
  },

  close() {
    const existing = document.getElementById('gv-lightbox-overlay');
    if (existing) existing.remove();
    if (this._keyHandler) {
      window.removeEventListener('keydown', this._keyHandler);
      this._keyHandler = null;
    }
  },

  _bindKeys(hasNav) {
    this._keyHandler = (e) => {
      if (e.key === 'Escape') this.close();
      else if (hasNav && e.key === 'ArrowLeft') this.prev();
      else if (hasNav && e.key === 'ArrowRight') this.next();
    };
    window.addEventListener('keydown', this._keyHandler);
  }
};
