const API = 'http://27.50.29.181:3000/api';
let cfg = { categories: [], products: [] };
let allSubs = [];
let weekChart, affChart, clickChart, activityChart, revenueChart;
let chatPollInterval = null;

// ── AUTH ─────────────────────────────────────────────
if (sessionStorage.getItem('dashboard_auth') !== 'true') {
  window.location.href = '/login.html';
}
function doLogout() {
  sessionStorage.removeItem('dashboard_auth');
  window.location.href = '/login.html';
}

// ── TOAST & MODAL ──────────────────────────────────────
function openModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.add('show');
}
function closeModal(id) {
  const m = document.getElementById(id);
  if (m) m.classList.remove('show');
}

function showToast(title, msg, type = 'info', duration = 3500) {
  const icons = { success:'bx-check-circle', error:'bx-x-circle', warning:'bx-error', info:'bx-info-circle' };
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.innerHTML = `<i class='bx ${icons[type]}'></i><div class="toast-body"><div class="toast-title">${title}</div><div class="toast-msg">${msg}</div></div><i class='bx bx-x toast-close' onclick="this.parentElement.remove()"></i>`;
  document.getElementById('toast-container').appendChild(t);
  setTimeout(() => { t.classList.add('hide'); setTimeout(() => t.remove(), 400); }, duration);
}

// ── THEME ────────────────────────────────────────────
function initTheme() {
  const saved = localStorage.getItem('theme') || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
  document.getElementById('theme-icon').className = saved === 'dark' ? 'bx bx-moon' : 'bx bx-sun';
}
document.getElementById('theme-toggle').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  document.getElementById('theme-icon').className = next === 'dark' ? 'bx bx-moon' : 'bx bx-sun';
});

// ── TABS ─────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll('.nav-links li').forEach(li => {
    li.addEventListener('click', () => openTab(li.getAttribute('data-tab')));
  });
}
function openTab(id) {
  document.querySelectorAll('.nav-links li').forEach(li => {
    li.classList.toggle('active', li.getAttribute('data-tab') === id);
  });
  document.querySelectorAll('.tab-content').forEach(s => s.classList.toggle('active', s.id === id));
  document.getElementById('page-title').innerText = id.charAt(0).toUpperCase() + id.slice(1);
  if (id === 'orders') fetchOrders();
  if (id === 'subscribers') fetchSubscribers();
  if (id === 'analytics') fetchAnalytics();
  if (id === 'credentials') fetchSecrets();
  if (id === 'trials') fetchTrials();
  if (id === 'flashsale') fetchFlashSale();
  if (id === 'affiliates') fetchAffiliatesData();
  if (id === 'withdrawals') fetchWithdrawalsData();
  if (id === 'reports') loadReports();
  if (id === 'support') {
    fetchChats();
    // Clear any existing interval then start fresh
    if (chatPollInterval) clearInterval(chatPollInterval);
    chatPollInterval = setInterval(fetchChats, 4000);
  } else {
    // Stop polling when leaving support tab
    if (chatPollInterval) { clearInterval(chatPollInterval); chatPollInterval = null; }
  }
}

document.getElementById('toggle-sidebar').addEventListener('click', (e) => {
  e.stopPropagation();
  document.getElementById('sidebar').classList.toggle('show');
});

document.addEventListener('click', (e) => {
  const sidebar = document.getElementById('sidebar');
  const toggleBtn = document.getElementById('toggle-sidebar');
  if (window.innerWidth <= 768 && sidebar.classList.contains('show')) {
    if (!sidebar.contains(e.target) && !toggleBtn.contains(e.target)) {
      sidebar.classList.remove('show');
    }
  }
});

// ── SSE ──────────────────────────────────────────────
function initSSE() {
  const es = new EventSource(`${API}/sse`);
  es.addEventListener('new_order', e => {
    const d = JSON.parse(e.data);
    const banner = document.getElementById('live-banner');
    document.getElementById('live-banner-text').innerText = `🔔 Order Baru! ${d.username} — Rp ${d.amount.toLocaleString('id-ID')} (${d.orderId})`;
    banner.style.display = 'flex';
    showToast('Order Baru Masuk!', `${d.username} menunggu ACC`, 'warning', 8000);
    const badge = document.getElementById('notif-badge');
    badge.style.display = 'block';
    const nb = document.getElementById('nav-badge-orders');
    nb.style.display = 'inline';
    nb.innerText = parseInt(nb.innerText || 0) + 1;
  });
  es.addEventListener('order_update', () => fetchOrders());
  
  es.addEventListener('new_chat_message', e => {
    const d = JSON.parse(e.data);
    showToast('Pesan Chat Baru!', `Dari ${d.username}: "${d.message.substring(0,30)}..."`, 'info', 5000);
    playNotif();
    
    // Update badge in sidebar
    const chatBadge = document.getElementById('nav-badge-chat');
    chatBadge.style.display = 'inline';
    chatBadge.innerText = parseInt(chatBadge.innerText || 0) + 1;

    // Refresh if support tab or current chat is active
    if (activeChatUserId === d.userId) {
      openChat(d.userId, d.username);
    } else {
      fetchChats();
    }
  });

  es.addEventListener('affiliate_log', e => {
    const d = JSON.parse(e.data);
    appendAffiliateLog(d);
    // Refresh stats automatically
    if (document.getElementById('affiliates').classList.contains('active')) {
      fetchAffiliatesData();
    }
  });
}
function closeLiveBanner() {
  document.getElementById('live-banner').style.display = 'none';
}

// ── STATUS ───────────────────────────────────────────
async function restartBot() {
  if (!confirm('Apakah Anda yakin ingin merestart bot? Koneksi dashboard akan terputus sementara.')) return;
  try {
    const res = await fetch(`${API}/restart`, { method: 'POST' }).then(r => r.json());
    if (res.success) {
      showToast('Restarting...', 'Bot sedang merestart. Silakan tunggu 30 detik lalu refresh halaman.', 'warning');
      setTimeout(() => window.location.reload(), 30000);
    }
  } catch (e) { showToast('Error', 'Gagal merestart bot', 'error'); }
}

async function fetchStatus() {
  try {
    const d = await fetch(`${API}/status`).then(r => r.json());
    const el = document.getElementById('bot-status');
    const dot = document.getElementById('sidebar-dot');
    el.innerText = d.online ? 'Online' : 'Offline';
    el.className = d.online ? 'status-online' : 'status-offline';
    dot.className = 'status-dot ' + (d.online ? 'online' : 'offline');
    document.getElementById('sidebar-status').innerText = d.online ? 'Online' : 'Offline';
    
    // Also fetch admin status
    fetchAdminStatus();
  } catch { document.getElementById('bot-status').innerText = 'Error'; }
}

async function fetchAdminStatus() {
  try {
    const res = await fetch(`${API}/admin-status`).then(r => r.json());
    if (res.success) {
      const checkbox = document.getElementById('admin-status-checkbox');
      const label = document.getElementById('admin-status-label');
      if (checkbox) checkbox.checked = res.status === 'online';
      if (label) {
        label.innerText = `STATUS: ${res.status.toUpperCase()}`;
        label.style.color = res.status === 'online' ? 'var(--success)' : 'var(--danger)';
      }
    }
  } catch (e) { console.error('Admin status fetch error', e); }
}

async function toggleAdminStatus() {
  const checkbox = document.getElementById('admin-status-checkbox');
  const label = document.getElementById('admin-status-label');
  const status = checkbox.checked ? 'online' : 'offline';
  
  try {
    const res = await fetch(`${API}/admin-status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    }).then(r => r.json());
    
    if (res.success) {
      label.innerText = `STATUS: ${status.toUpperCase()}`;
      label.style.color = status === 'online' ? 'var(--success)' : 'var(--danger)';
      showToast('Status Update', `Admin sekarang sedang ${status}.`, 'info');
    }
  } catch (e) {
    showToast('Error', 'Gagal update status admin', 'error');
    checkbox.checked = !checkbox.checked; // Revert
  }
}

async function fetchTunnel() {
  try {
    const res = await fetch(`${API}/tunnel`).then(r => r.json());
    if (res.success && res.url) {
      const card = document.getElementById('public-url-card');
      const link = document.getElementById('public-url').querySelector('a');
      card.style.display = 'flex';
      link.href = res.url;
      link.innerText = res.url;
    }
  } catch (e) { console.error('Tunnel fetch error', e); }
}

// ── ANALYTICS ────────────────────────────────────────
async function fetchAnalytics() {
  try {
    const res = await fetch(`${API}/analytics`).then(r => r.json());
    if (!res.success) return;
    const d = res.data;

    // Dashboard cards
    document.getElementById('daily-income').innerText = `Rp ${d.totalDailySales.toLocaleString('id-ID')}`;
    if (document.getElementById('daily-sales')) document.getElementById('daily-sales').innerText = d.salesCount;
    document.getElementById('active-subs').innerText = d.activeSubscribers;
    if (document.getElementById('month-revenue')) {
      document.getElementById('month-revenue').innerText = `Rp ${d.thisMonth.toLocaleString('id-ID')}`;
      document.getElementById('last-month-revenue').innerText = `Rp ${d.lastMonth.toLocaleString('id-ID')}`;
    }

    // Analytics tab cards
    if (document.getElementById('an-this-month')) {
      document.getElementById('an-this-month').innerText = `Rp ${d.thisMonth.toLocaleString('id-ID')}`;
      document.getElementById('an-last-month').innerText = `Rp ${d.lastMonth.toLocaleString('id-ID')}`;
      document.getElementById('an-subs').innerText = d.activeSubscribers;
      document.getElementById('an-today-sales').innerText = d.salesCount;
    }

    // Daily sales breakdown
    const bd = document.getElementById('sales-breakdown');
    if (bd) {
      bd.innerHTML = Object.keys(d.salesByProduct).length === 0
        ? '<p style="color:var(--text-muted);font-size:0.85rem">Belum ada penjualan hari ini.</p>'
        : Object.entries(d.salesByProduct).map(([pid, cnt]) => {
            const name = cfg.products.find(p => p.id === pid)?.name?.replace(/<[^>]+>/g,'').trim() || pid;
            return `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px;background:var(--input-bg);border-radius:6px;font-size:0.87rem"><span>📦 ${name.substring(0,22)}</span><strong>${cnt}x</strong></div>`;
          }).join('');
    }

    // Click chart (dashboard + analytics)
    if (d.topClicks?.length) {
      const labels = d.topClicks.map(c => cfg.products.find(p => p.id === c.productId)?.name?.replace(/<[^>]+>/g,'').trim().substring(0,14) || c.productId);
      const vals = d.topClicks.map(c => c.clicks);
      updateBarChart(activityChart, labels, vals);
      if (clickChart) updateBarChart(clickChart, labels, vals);
    }

    // 7-day line chart
    if (d.sevenDays) {
      const labels = d.sevenDays.map(x => x.date);
      const values = d.sevenDays.map(x => x.total);
      
      if (weekChart) {
        weekChart.data.labels = labels;
        weekChart.data.datasets[0].data = values;
        weekChart.update();
      }
      
      if (revenueChart) {
        revenueChart.data.labels = labels;
        revenueChart.data.datasets[0].data = values;
        revenueChart.update();
      }
    }

    // Affiliates doughnut
    if (affChart && d.topAffiliates?.length) {
      affChart.data.labels = d.topAffiliates.map(a => a.code);
      affChart.data.datasets[0].data = d.topAffiliates.map(a => a.monthlyEarned);
      affChart.update();
    }
  } catch (e) { console.error('Analytics error', e); }
}

function updateBarChart(chart, labels, data) {
  if (!chart) return;
  chart.data.labels = labels;
  chart.data.datasets[0].data = data;
  chart.update();
}

// ── CHARTS INIT ───────────────────────────────────────
function initCharts() {
  const barCfg = (color) => ({
    type: 'bar',
    data: { labels: [], datasets: [{ label: 'Clicks', data: [], backgroundColor: color, borderRadius: 5 }] },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#94a3b8', precision: 0 } }, x: { grid: { display: false }, ticks: { color: '#94a3b8' } } } }
  });

  const ctx1 = document.getElementById('activityChart');
  if (ctx1) activityChart = new Chart(ctx1, barCfg('rgba(59,130,246,0.6)'));

  const ctx2 = document.getElementById('weekChart');
  if (ctx2) {
    weekChart = new Chart(ctx2, {
      type: 'line',
      data: { labels: [], datasets: [{ label: 'Revenue', data: [], borderColor: '#10b981', backgroundColor: 'rgba(16,185,129,0.1)', fill: true, tension: 0.4, pointBackgroundColor: '#10b981' }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: '#94a3b8', callback: v => 'Rp '+v.toLocaleString('id-ID') } }, x: { grid: { display: false }, ticks: { color: '#94a3b8' } } } }
    });
  }

  const ctx3 = document.getElementById('affChart');
  if (ctx3) {
    affChart = new Chart(ctx3, {
      type: 'doughnut',
      data: { labels: [], datasets: [{ data: [], backgroundColor: ['#3b82f6','#8b5cf6','#10b981','#f59e0b','#ef4444'] }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { color: '#94a3b8', font: { size: 11 } } } } }
    });
  }

  const ctx4 = document.getElementById('clickChart');
  if (ctx4) clickChart = new Chart(ctx4, barCfg('rgba(139,92,246,0.6)'));

  const ctx5 = document.getElementById('revenueChart');
  if (ctx5) {
    revenueChart = new Chart(ctx5, {
      type: 'line',
      data: { labels: [], datasets: [{ label: 'Revenue', data: [], borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,0.1)', fill: true, tension: 0.4, pointBackgroundColor: '#3b82f6', pointRadius: 4 }] },
      options: { 
        responsive: true, 
        maintainAspectRatio: false, 
        plugins: { legend: { display: false } }, 
        scales: { 
          y: { 
            beginAtZero: true, 
            grid: { color: 'rgba(255,255,255,0.05)' }, 
            ticks: { color: '#94a3b8', callback: v => 'Rp '+v.toLocaleString('id-ID') } 
          }, 
          x: { grid: { display: false }, ticks: { color: '#94a3b8' } } 
        } 
      }
    });
  }
}

// ── ORDERS ───────────────────────────────────────────
async function fetchOrders() {
  const status = document.getElementById('order-filter')?.value || 'all';
  const tbody = document.getElementById('orders-body');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--text-muted)">Loading...</td></tr>';
  try {
    const res = await fetch(`${API}/orders?status=${status}&limit=100`).then(r => r.json());
    if (!res.success || !res.data.length) {
      tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--text-muted)">Tidak ada order.</td></tr>';
      return;
    }
    tbody.innerHTML = res.data.map(o => {
      const statusBadge = {
        waiting_approval: '<span class="status-badge badge-waiting">⏳ Menunggu</span>',
        approved: '<span class="status-badge badge-approved">✅ Approved</span>',
        rejected: '<span class="status-badge badge-rejected">❌ Rejected</span>',
        pending: '<span class="status-badge badge-pending">🕐 Pending</span>',
        expired: '<span class="status-badge badge-expired">🗑️ Expired</span>'
      }[o.status] || `<span class="status-badge">${o.status}</span>`;
      const date = new Date(o.createdAt).toLocaleString('id-ID', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' });
      const prodName = (o.productId || '').split(':')[0].substring(0, 20);
      const proof = o.proofUrl ? `<button class="btn btn-sm btn-secondary" onclick="showProof('${o.proofUrl}')"><i class='bx bx-image'></i></button>` : '';
      const actions = o.status === 'waiting_approval'
        ? `<div style="display:flex;gap:6px">${proof}<button class="btn btn-sm btn-success" onclick="orderAction('${o.orderId}','approve')"><i class='bx bx-check'></i></button><button class="btn btn-sm btn-danger" onclick="orderAction('${o.orderId}','reject')"><i class='bx bx-x'></i></button></div>`
        : proof || '—';
      return `<tr><td><code style="font-size:0.78rem">${o.orderId}</code></td><td><code style="font-size:0.78rem">${o.userId}</code></td><td>${prodName}</td><td>Rp ${(o.amount||0).toLocaleString('id-ID')}</td><td>${statusBadge}</td><td style="font-size:0.8rem;color:var(--text-muted)">${date}</td><td>${actions}</td></tr>`;
    }).join('');
  } catch(e) { showToast('Error', 'Gagal memuat orders', 'error'); }
}

async function orderAction(orderId, action) {
  if (action === 'approve') {
    document.getElementById('approve-order-id').value = orderId;
    document.getElementById('support-ss-input').value = '';
    document.getElementById('approve-modal').classList.add('show');
    return;
  }
  
  try {
    const res = await fetch(`${API}/orders/${orderId}/${action}`, { method: 'POST' }).then(r => r.json());
    if (res.success) { showToast('Berhasil', `Order ditolak!`, 'success'); fetchOrders(); }
    else showToast('Gagal', res.message, 'error');
  } catch { showToast('Error', 'Koneksi gagal', 'error'); }
}

async function submitApproval() {
  const orderId = document.getElementById('approve-order-id').value;
  const fileInput = document.getElementById('support-ss-input');
  const btn = document.getElementById('btn-confirm-approve');
  const file = fileInput.files[0];
  
  let screenshotUrl = null;
  
  btn.disabled = true;
  btn.innerHTML = "<i class='bx bx-loader bx-spin'></i> Memproses...";
  
  try {
    // 1. Upload SS if exists
    if (file) {
      const reader = new FileReader();
      const uploadPromise = new Promise((resolve, reject) => {
        reader.onload = async (e) => {
          try {
            const upRes = await fetch(`${API}/chats/upload`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ image: e.target.result, fileName: file.name })
            }).then(r => r.json());
            if (upRes.success) resolve(upRes.url);
            else reject(upRes.error);
          } catch (err) { reject(err); }
        };
        reader.readAsDataURL(file);
      });
      screenshotUrl = await uploadPromise;
    }
    
    // 2. Call Approve API
    const res = await fetch(`${API}/orders/${orderId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supportScreenshot: screenshotUrl })
    }).then(r => r.json());
    
    if (res.success) {
      showToast('✅ Berhasil', 'Order telah disetujui & testimoni dikirim.', 'success');
      closeModal('approve-modal');
      fetchOrders();
    } else {
      showToast('❌ Gagal', res.message, 'error');
    }
  } catch (err) {
    showToast('❌ Error', 'Terjadi kesalahan sistem.', 'error');
    console.error(err);
  } finally {
    btn.disabled = false;
    btn.innerHTML = "<i class='bx bx-check'></i> Approve Sekarang";
  }
}

function showProof(url) {
  document.getElementById('proof-img').src = url;
  document.getElementById('proof-modal').classList.add('show');
}

// ── SUBSCRIBERS ──────────────────────────────────────
async function fetchSubscribers() {
  try {
    const res = await fetch(`${API}/subscribers`).then(r => r.json());
    if (!res.success) return;
    allSubs = res.data;
    renderSubs(allSubs);
  } catch { showToast('Error', 'Gagal memuat subscribers', 'error'); }
}

function renderSubs(data) {
  const tbody = document.getElementById('subs-body');
  if (!tbody) return;
  if (!data.length) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--text-muted)">Tidak ada subscriber.</td></tr>'; return; }
  tbody.innerHTML = data.map(s => {
    const exp = s.expiresAt ? new Date(s.expiresAt).toLocaleDateString('id-ID') : '∞ Lifetime';
    const days = s.expiresAt === null ? '∞' : (s.daysLeft !== null ? s.daysLeft : '—');
    const statusBadge = !s.expiresAt
      ? '<span class="status-badge badge-lifetime">♾️ Lifetime</span>'
      : s.isExpired
        ? '<span class="status-badge badge-rejected">❌ Expired</span>'
        : s.daysLeft <= 3
          ? '<span class="status-badge badge-expiring">⚠️ Hampir Habis</span>'
          : '<span class="status-badge badge-approved">✅ Aktif</span>';
    const daysColor = typeof days === 'number' && days <= 3 ? 'color:var(--warning)' : '';
    return `<tr><td><code style="font-size:0.78rem">${s.userId}</code></td><td>${(s.productName||'').replace(/<[^>]+>/g,'').trim().substring(0,30)}</td><td style="font-size:0.82rem">${exp}</td><td style="${daysColor};font-weight:600">${days}</td><td>${statusBadge}</td></tr>`;
  }).join('');
}

function filterSubscribers() {
  const q = document.getElementById('sub-search')?.value?.toLowerCase() || '';
  renderSubs(allSubs.filter(s => s.userId.includes(q) || (s.productName||'').toLowerCase().includes(q)));
}

async function exportOrders() {
  showToast('🔄 Menyiapkan data Excel...', 'info');
  window.location.href = `${API}/export-orders`;
}

async function fetchSecrets() {
  try {
    const res = await fetch(`${API}/secrets`);
    const data = await res.json();
    const form = document.getElementById('secrets-form');
    Object.entries(data).forEach(([key, val]) => {
      const input = form.querySelector(`[name="${key}"]`);
      if (input) input.value = val;
    });
  } catch (e) { showToast('Error', 'Gagal memuat credentials', 'error'); }
}

async function saveSecrets() {
  const form = document.getElementById('secrets-form');
  const formData = new FormData(form);
  const data = Object.fromEntries(formData.entries());

  try {
    const res = await fetch(`${API}/secrets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    const result = await res.json();
    if (result.success) {
      showToast('Berhasil', result.message, 'success');
    }
  } catch (e) { showToast('Error', 'Gagal menyimpan secrets', 'error'); }
}

// ── BROADCAST ────────────────────────────────────────
async function countRecipients() {
  try {
    const res = await fetch(`${API}/subscribers`).then(r => r.json());
    const active = res.data.filter(s => s.expiresAt === null || !s.isExpired);
    const unique = new Set(active.map(s => s.userId)).size;
    document.getElementById('bc-recipient-count').innerHTML = `<strong style="color:var(--primary)">${unique} pengguna</strong> akan menerima pesan ini.`;
  } catch { showToast('Error', 'Gagal menghitung penerima', 'error'); }
}

async function sendBroadcast() {
  const msg = document.getElementById('bc-message')?.value?.trim();
  const img = document.getElementById('bc-image-url')?.value?.trim();
  if (!msg) return showToast('Peringatan', 'Pesan tidak boleh kosong!', 'warning');
  const btn = document.getElementById('bc-send-btn');
  const resultEl = document.getElementById('bc-result');
  btn.disabled = true; btn.innerHTML = "<i class='bx bx-loader bx-spin'></i> Mengirim...";
  try {
    const res = await fetch(`${API}/broadcast`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: msg, imageUrl: img }) }).then(r => r.json());
    if (res.success) {
      showToast('Broadcast Berhasil!', `Terkirim ke ${res.sent} user`, 'success');
      resultEl.style.display = 'block';
      resultEl.innerHTML = `<div class="alert alert-info"><i class='bx bx-check-circle'></i> Terkirim: <strong>${res.sent}</strong> | Gagal: <strong>${res.failed}</strong> | Total: <strong>${res.total}</strong></div>`;
    } else showToast('Gagal', res.error, 'error');
  } catch { showToast('Error', 'Koneksi gagal', 'error'); }
  finally { btn.disabled = false; btn.innerHTML = "<i class='bx bx-send'></i> Kirim Sekarang"; }
}

// ── CONFIG ───────────────────────────────────────────
async function fetchConfig() {
  try {
    const data = await fetch(`${API}/config`).then(r => r.json());
    cfg = data;
    populateForm(data);
    renderProducts(data.products || []);
    renderCustomButtons(data.customButtons || []);
    renderPromoButtons(data.customButtons || []);
    
    // Trial Settings
    if (data.trialSettings) {
      document.getElementById('trial-enabled').value = data.trialSettings.enabled.toString();
      document.getElementById('trial-role-id').value = data.trialSettings.roleId || '';
      document.getElementById('trial-duration').value = data.trialSettings.duration || '2 days';
    }
  } catch { showToast('Error', 'Gagal memuat konfigurasi', 'error'); }
}

function populateForm(data) {
  const fields = [
    'DROPDOWN_1_NAME','DROPDOWN_2_NAME','VVIP_PRODUCT_IDS',
    'ADMIN_ORDER_CHANNEL_ID','ADMIN_WD_CHANNEL_ID','PROOF_CHANNEL_ID','AFFILIATE_LOG_CHANNEL_ID',
    'qrisImageFileName',
    'adminChannelId', 'affiliateWdChannelId', 'proofChannelId', 'logChannelId', 'notificationChannelId', 'storeChannelId', 'storeMessageId'
  ];
  fields.forEach(f => { const el = document.getElementById(f); if (el) el.value = data[f] || ''; });
}

async function saveConfig() {
  try {
    const saved = await fetch(`${API}/config`).then(r => r.json());
    const fields = [
      'DROPDOWN_1_NAME','DROPDOWN_2_NAME','VVIP_PRODUCT_IDS',
      'ADMIN_ORDER_CHANNEL_ID','ADMIN_WD_CHANNEL_ID','PROOF_CHANNEL_ID','AFFILIATE_LOG_CHANNEL_ID',
      'qrisImageFileName',
      'adminChannelId', 'affiliateWdChannelId', 'proofChannelId', 'logChannelId', 'notificationChannelId', 'storeChannelId', 'storeMessageId'
    ];
    fields.forEach(f => { const el = document.getElementById(f); if (el && el.value !== undefined) saved[f] = el.value.trim(); });
    saved.products = cfg.products;
    saved.categories = cfg.categories;
    saved.customButtons = cfg.customButtons || [];
    const res = await fetch(`${API}/config`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(saved) }).then(r => r.json());
    if (res.success) showToast('Tersimpan!', 'Konfigurasi berhasil diperbarui.', 'success');
    else showToast('Gagal', 'Gagal menyimpan.', 'error');
  } catch { showToast('Error', 'Koneksi gagal', 'error'); }
}

// ── PRODUCTS ─────────────────────────────────────────
function renderProducts(products) {
  const grid = document.getElementById('products-grid');
  if (!grid) return;
  if (!products.length) { grid.innerHTML = '<p style="color:var(--text-muted)">Belum ada produk.</p>'; return; }
  const catMap = Object.fromEntries((cfg.categories || []).map(c => [c.id, c.name]));
  grid.innerHTML = products.map(p => {
    const prices = Object.values(p.pricing || {}).map(d => `Rp ${d.price.toLocaleString('id-ID')}`).join(' · ');
    const hiddenBadge = p.isHidden ? '<span class="status-badge badge-rejected" style="margin-left:8px; font-size:0.65rem;"><i class="bx bx-hide"></i> Archived</span>' : '';
    return `<div class="product-card" draggable="true" data-id="${p.id}" ${p.isHidden ? 'style="opacity:0.8; border-color:var(--danger);"' : ''}>
      <div class="product-header"><span class="product-title">${p.name.replace(/<[^>]+>/g,'').trim().substring(0,30)}${hiddenBadge}</span><span class="product-category">${catMap[p.categoryId]||p.categoryId||'—'}</span></div>
      <div class="product-role"><i class='bx bx-shield'></i>${p.roleId}</div>
      <div class="product-desc">${p.description||''}</div>
      <div style="font-size:0.78rem;color:var(--text-muted);margin-bottom:14px">${prices}</div>
      <div class="product-actions"><button class="btn btn-sm btn-outline" onclick='editProduct(${JSON.stringify(p.id)})'><i class='bx bx-edit'></i> Edit</button><button class="btn btn-sm btn-danger" onclick='deleteProduct("${p.id}")'><i class='bx bx-trash'></i></button></div>
    </div>`;
  }).join('');

  // Set up Drag and Drop
  setupProductDragAndDrop(grid);

  // Update Flash Sale product dropdown
  const fsSelect = document.getElementById('fs-product');
  if (fsSelect) {
    fsSelect.innerHTML = products.map(p => `<option value="${p.id}">${p.name.replace(/<[^>]+>/g,'').trim()}</option>`).join('');
  }
}

function setupProductDragAndDrop(grid) {
  const cards = grid.querySelectorAll('.product-card');
  cards.forEach(card => {
    card.addEventListener('dragstart', (e) => {
      if (e.target.closest('button') || e.target.closest('a') || e.target.closest('input') || e.target.closest('select')) {
        e.preventDefault();
        return;
      }
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', card.getAttribute('data-id'));
    });

    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      saveNewProductOrder();
    });
  });

  grid.removeEventListener('dragover', handleGridDragOver);
  grid.addEventListener('dragover', handleGridDragOver);
}

function handleGridDragOver(e) {
  e.preventDefault();
  const grid = document.getElementById('products-grid');
  const draggingCard = grid.querySelector('.product-card.dragging');
  if (!draggingCard) return;
  const siblings = [...grid.querySelectorAll('.product-card:not(.dragging)')];

  let nextSibling = null;
  for (const sibling of siblings) {
    const box = sibling.getBoundingClientRect();
    if (e.clientY < box.top) {
      nextSibling = sibling;
      break;
    } else if (e.clientY >= box.top && e.clientY <= box.bottom) {
      if (e.clientX < box.left + box.width / 2) {
        nextSibling = sibling;
        break;
      }
    }
  }

  grid.insertBefore(draggingCard, nextSibling);
}

function saveNewProductOrder() {
  const grid = document.getElementById('products-grid');
  const cards = [...grid.querySelectorAll('.product-card')];
  const newOrderIds = cards.map(card => card.getAttribute('data-id'));

  const reordered = [];
  newOrderIds.forEach(id => {
    const prod = cfg.products.find(p => p.id === id);
    if (prod) reordered.push(prod);
  });

  cfg.products.forEach(p => {
    if (!newOrderIds.includes(p.id)) {
      reordered.push(p);
    }
  });

  cfg.products = reordered;
  saveConfig();
}

function openProductModal(editing = false) {
  document.getElementById('product-modal-title').innerHTML = editing ? "<i class='bx bx-edit'></i> Edit Product" : "<i class='bx bx-plus-circle'></i> Add Product";
  if (!editing) { document.getElementById('product-form').reset(); document.getElementById('prod-original-id').value = ''; document.getElementById('pricing-list').innerHTML = ''; document.getElementById('prod-isHidden').checked = false; }
  const sel = document.getElementById('prod-category');
  sel.innerHTML = (cfg.categories || []).map(c => `<option value="${c.id}">${c.name}</option>`).join('');
  document.getElementById('product-modal').classList.add('show');
}

function editProduct(id) {
  const p = cfg.products.find(x => x.id === id);
  if (!p) return;
  document.getElementById('prod-original-id').value = p.id;
  document.getElementById('prod-id').value = p.id;
  document.getElementById('prod-name').value = p.name;
  document.getElementById('prod-roleId').value = p.roleId;
  document.getElementById('prod-description').value = p.description || '';
  document.getElementById('prod-isHidden').checked = p.isHidden || false;
  openProductModal(true);
  document.getElementById('prod-category').value = p.categoryId || '';
  const pl = document.getElementById('pricing-list'); pl.innerHTML = '';
  Object.entries(p.pricing || {}).forEach(([k, v]) => { addPricingRow(k, v.label, v.price); });
}

function addPricingRow(id = '', label = '', price = '') {
  const row = document.createElement('div');
  row.className = 'pricing-row';
  row.innerHTML = `<input class="form-control" placeholder="ID (e.g. 1_bulan)" value="${id}"><input class="form-control" placeholder="Label (e.g. 1 Bulan)" value="${label}"><input class="form-control" type="number" placeholder="Harga" value="${price}"><button type="button" class="btn-icon" onclick="this.parentElement.remove()"><i class='bx bx-trash'></i></button>`;
  document.getElementById('pricing-list').appendChild(row);
}

function saveProductForm() {
  const oid = document.getElementById('prod-original-id').value;
  const id = document.getElementById('prod-id').value.trim();
  const name = document.getElementById('prod-name').value.trim();
  const catId = document.getElementById('prod-category').value;
  const roleId = document.getElementById('prod-roleId').value.trim();
  const desc = document.getElementById('prod-description').value.trim();
  const isHidden = document.getElementById('prod-isHidden').checked;
  if (!id || !name || !roleId) return showToast('Peringatan', 'Semua field wajib diisi!', 'warning');
  const pricing = {};
  document.querySelectorAll('#pricing-list .pricing-row').forEach(row => {
    const inputs = row.querySelectorAll('input');
    if (inputs[0].value && inputs[2].value) pricing[inputs[0].value] = { label: inputs[1].value, price: parseInt(inputs[2].value) };
  });
  const product = { id, name, categoryId: catId, roleId, description: desc, pricing, isHidden };
  if (oid) cfg.products = cfg.products.map(p => p.id === oid ? product : p);
  else cfg.products.push(product);
  saveConfig().then(() => { renderProducts(cfg.products); closeModal('product-modal'); showToast('Berhasil', `Produk "${name}" disimpan.`, 'success'); });
}

function deleteProduct(id) {
  if (!confirm('Hapus produk ini?')) return;
  cfg.products = cfg.products.filter(p => p.id !== id);
  saveConfig().then(() => { renderProducts(cfg.products); showToast('Dihapus', 'Produk berhasil dihapus.', 'info'); });
}

function openCategoryModal() { renderCategoryList(); document.getElementById('category-modal').classList.add('show'); }

function renderCategoryList() {
  document.getElementById('category-list').innerHTML = (cfg.categories || []).map(c =>
    `<div class="category-item"><div class="category-info"><strong>${c.name}</strong><small>ID: ${c.id}</small></div><button class="btn-icon" onclick="deleteCategory('${c.id}')"><i class='bx bx-trash'></i></button></div>`
  ).join('');
}

function addCategory() {
  const id = document.getElementById('cat-id').value.trim();
  const name = document.getElementById('cat-name').value.trim();
  if (!id || !name) return showToast('Peringatan', 'ID dan Nama wajib diisi!', 'warning');
  if (cfg.categories.find(c => c.id === id)) return showToast('Peringatan', 'ID sudah ada!', 'warning');
  cfg.categories.push({ id, name });
  saveConfig().then(() => { renderCategoryList(); document.getElementById('cat-id').value = ''; document.getElementById('cat-name').value = ''; showToast('Berhasil', `Kategori "${name}" ditambahkan.`, 'success'); });
}

function deleteCategory(id) {
  if (!confirm('Hapus kategori ini?')) return;
  cfg.categories = cfg.categories.filter(c => c.id !== id);
  cfg.products.forEach(p => { if (p.categoryId === id) p.categoryId = null; });
  saveConfig().then(() => { renderCategoryList(); renderProducts(cfg.products); showToast('Dihapus', 'Kategori berhasil dihapus.', 'info'); });
}

// ── TRIALS ───────────────────────────────────────────
async function fetchTrials() {
  const tbody = document.getElementById('trials-body');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--text-muted)">Loading...</td></tr>';
  try {
    const res = await fetch(`${API}/trials`).then(r => r.json());
    if (!res.success || !res.data.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--text-muted)">Belum ada yang mengklaim trial.</td></tr>';
      return;
    }
    tbody.innerHTML = res.data.map(t => {
      const claimed = new Date(t.claimedAt).toLocaleString('id-ID');
      const expires = new Date(t.expiresAt).toLocaleString('id-ID');
      const isExpired = t.expiresAt <= Date.now();
      const status = isExpired ? '<span class="status-badge badge-rejected">Expired</span>' : '<span class="status-badge badge-approved">Active</span>';
      return `<tr>
        <td><code style="font-size:0.78rem">${t.userId}</code></td>
        <td style="font-size:0.8rem;color:var(--text-muted)">${claimed}</td>
        <td style="font-size:0.8rem;color:var(--text-muted)">${expires}</td>
        <td>${status}</td>
        <td>
          <button class="btn btn-sm btn-outline" onclick="trialDM('${t.userId}')"><i class='bx bx-message-rounded-detail'></i> DM</button>
        </td>
      </tr>`;
    }).join('');
  } catch(e) { showToast('Error', 'Gagal memuat data trial', 'error'); }
}

async function saveTrialSettings() {
  try {
    const enabled = document.getElementById('trial-enabled').value === 'true';
    const roleId = document.getElementById('trial-role-id').value.trim();
    const duration = document.getElementById('trial-duration').value.trim();

    const data = await fetch(`${API}/config`).then(r => r.json());
    data.trialSettings = { enabled, roleId, duration };

    const res = await fetch(`${API}/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    }).then(r => r.json());

    if (res.success) {
      showToast('Berhasil', 'Pengaturan trial disimpan!', 'success');
    } else {
      showToast('Gagal', res.error, 'error');
    }
  } catch (e) { showToast('Error', 'Gagal menyimpan pengaturan trial', 'error'); }
}

async function trialDM(userId) {
  const msg = prompt(`Kirim DM ke user ${userId}:`);
  if (!msg) return;
  
  try {
    const res = await fetch(`${API}/trials/dm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, message: msg })
    }).then(r => r.json());

    if (res.success) {
      showToast('Terkirim!', `Pesan berhasil dikirim ke ${userId}`, 'success');
    } else {
      showToast('Gagal', res.error, 'error');
    }
  } catch (e) { showToast('Error', 'Gagal mengirim DM', 'error'); }
}

// ── FLASH SALE ───────────────────────────────────────
async function fetchFlashSale() {
  try {
    const res = await fetch(`${API}/flash-sales`).then(r => r.json());
    const info = document.getElementById('active-flashsale-info');
    const detail = document.getElementById('active-sale-detail');
    
    if (res.success && res.data) {
      const s = res.data;
      const p = cfg.products.find(x => x.id === s.productId);
      const name = p ? p.name.replace(/<[^>]+>/g,'').trim() : s.productId;
      info.style.display = 'flex';
      detail.innerHTML = `<strong>${name}</strong> diskon <strong>${s.discountPercentage}%</strong> hingga ${new Date(s.expiresAt).toLocaleString('id-ID')}`;
    } else {
      info.style.display = 'none';
    }
  } catch (e) { console.error('Error fetching flash sale', e); }
}

async function startFlashSale() {
  const productId = document.getElementById('fs-product').value;
  const discountPercentage = parseInt(document.getElementById('fs-discount').value);
  const durationMs = parseInt(document.getElementById('fs-duration').value);

  if (!discountPercentage || discountPercentage < 1 || discountPercentage > 99) {
    return showToast('Peringatan', 'Persentase diskon tidak valid (1-99)!', 'warning');
  }

  if (!confirm('Mulai Flash Sale sekarang? Notifikasi akan dikirim ke semua channel.')) return;

  try {
    const res = await fetch(`${API}/flash-sales`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId, discountPercentage, durationMs })
    }).then(r => r.json());

    if (res.success) {
      showToast('FLASH SALE DIMULAI!', 'Notifikasi telah dikirim ke Discord & Telegram.', 'success');
      fetchFlashSale();
    } else {
      showToast('Gagal', res.error, 'error');
    }
  } catch (e) { showToast('Error', 'Koneksi gagal', 'error'); }
}

async function stopFlashSale() {
  if (!confirm('Hentikan Flash Sale sekarang?')) return;
  try {
    const res = await fetch(`${API}/flash-sales`, { method: 'DELETE' }).then(r => r.json());
    if (res.success) {
      showToast('Berhasil', 'Flash sale dihentikan.', 'info');
      fetchFlashSale();
    }
  } catch (e) { showToast('Error', 'Koneksi gagal', 'error'); }
}

// ── CUSTOM BUTTONS ───────────────────────────────────
function renderCustomButtons(buttons) {
  const tbody = document.getElementById('buttons-body');
  if (!tbody) return;
  if (!buttons || !buttons.length) { tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:40px">Belum ada custom button.</td></tr>'; return; }
  tbody.innerHTML = buttons.map(b => {
    return `<tr>
      <td><code style="font-size:0.78rem">${b.id}</code></td>
      <td><strong>${b.label}</strong></td>
      <td style="font-size:1.2rem">${b.emoji || '—'}</td>
      <td><a href="${b.url}" target="_blank" style="color:var(--primary)">Link <i class='bx bx-link-external'></i></a></td>
      <td>
        <button class="btn btn-sm btn-outline" onclick='editCustomButton(${JSON.stringify(b.id)})'><i class='bx bx-edit'></i> Edit</button>
        <button class="btn btn-sm btn-danger" onclick='deleteCustomButton("${b.id}")'><i class='bx bx-trash'></i></button>
      </td>
    </tr>`;
  }).join('');
}

function openButtonModal(editing = false) {
  document.getElementById('button-modal-title').innerHTML = editing ? "<i class='bx bx-edit'></i> Edit Button" : "<i class='bx bx-plus-circle'></i> Add Button";
  if (!editing) {
    document.getElementById('button-form').reset();
    document.getElementById('btn-original-id').value = '';
  }
  document.getElementById('button-modal').classList.add('show');
}

function editCustomButton(id) {
  const b = (cfg.customButtons || []).find(x => x.id === id);
  if (!b) return;
  document.getElementById('btn-original-id').value = b.id;
  document.getElementById('btn-id').value = b.id;
  document.getElementById('btn-name').value = b.label;
  document.getElementById('btn-emoji').value = b.emoji || '';
  document.getElementById('btn-url').value = b.url;
  openButtonModal(true);
}

function saveCustomButton() {
  const oid = document.getElementById('btn-original-id').value;
  const id = document.getElementById('btn-id').value.trim();
  const label = document.getElementById('btn-name').value.trim();
  const emoji = document.getElementById('btn-emoji').value.trim();
  const url = document.getElementById('btn-url').value.trim();
  
  if (!id || !label || !url) return showToast('Peringatan', 'ID, Nama, dan URL wajib diisi!', 'warning');
  
  if (!cfg.customButtons) cfg.customButtons = [];
  
  const buttonData = { id, label, emoji, url };
  
  if (oid) {
    cfg.customButtons = cfg.customButtons.map(b => b.id === oid ? buttonData : b);
  } else {
    if (cfg.customButtons.find(b => b.id === id)) return showToast('Peringatan', 'Button ID sudah ada!', 'warning');
    cfg.customButtons.push(buttonData);
  }
  
  saveConfig().then(() => {
    renderCustomButtons(cfg.customButtons);
    closeModal('button-modal');
    showToast('Berhasil', `Button "${label}" disimpan.`, 'success');
  });
}

function deleteCustomButton(id) {
  if (!confirm('Hapus button ini?')) return;
  if (!cfg.customButtons) return;
  cfg.customButtons = cfg.customButtons.filter(b => b.id !== id);
  saveConfig().then(() => {
    renderCustomButtons(cfg.customButtons);
    showToast('Dihapus', 'Button berhasil dihapus.', 'info');
  });
}

function closeModal(id) { document.getElementById(id).classList.remove('show'); }

// ── LIVE CHAT ────────────────────────────────────────
let activeChatUserId = null;
let chatUsers = [];

async function fetchChats() {
  try {
    const res = await fetch(`${API}/chats`).then(r => r.json());
    if (res.success) {
      chatUsers = res.data;
      renderChatUserList(chatUsers);
    }
  } catch (e) { console.error('Chat fetch error', e); }
}

function renderChatUserList(users) {
  const list = document.getElementById('chat-user-list');
  if (!list) return;
  if (!users.length) {
    list.innerHTML = '<p class="empty-state">Belum ada chat.</p>';
    return;
  }
  list.innerHTML = users.map(u => {
    const isActive = activeChatUserId === u.userId ? 'active' : '';
    const needsReply = u.lastSender === 'user' && u.unreadCount > 0;
    
    // Status Badge
    const statusLabel = needsReply 
      ? '<span class="status-badge status-waiting">⏳ Waiting</span>' 
      : '<span class="status-badge status-replied">✅ Replied</span>';

    const unread = u.unreadCount > 0 ? `<span class="chat-unread-badge ${needsReply ? 'glow-red' : ''}">${u.unreadCount}</span>` : '';
    const initials = u.username.substring(0, 2).toUpperCase();
    
    return `
      <div class="chat-user-item ${isActive} ${needsReply ? 'needs-reply' : ''}" data-userid="${u.userId}" onclick="openChat('${u.userId}', '${u.username}')">
        <div class="chat-user-avatar">${initials}</div>
        <div class="chat-user-info">
          <div class="chat-user-top">
            <strong>${u.username}</strong>
            <span class="chat-time">${u.lastMessage ? new Date(u.lastMessage).toLocaleTimeString('id-ID', {hour:'2-digit', minute:'2-digit'}) : ''}</span>
          </div>
          <div class="chat-user-bottom">
            ${statusLabel}
            ${unread}
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// Add notification sound
const notifSound = new Audio('https://assets.mixkit.co/active_storage/sfx/2358/2358-preview.mp3');
function playNotif() {
  try { notifSound.play(); } catch(e) {}
}

async function openChat(userId, username) {
  activeChatUserId = userId;
  const userHeader = document.getElementById('active-chat-user');
  const statusHeader = document.getElementById('active-chat-status');
  if (userHeader) userHeader.innerText = username;
  if (statusHeader) statusHeader.innerText = 'Online via Discord';
  
  const badge = document.getElementById('nav-badge-chat');
  if (badge) {
    badge.style.display = 'none';
    badge.innerText = '0';
  }

  document.querySelectorAll('.chat-user-item').forEach(el => {
    el.classList.toggle('active', el.getAttribute('data-userid') === userId);
  });

  try {
    const res = await fetch(`${API}/chats/${userId}`).then(r => r.json());
    if (res.success) {
      renderChatMessages(res.data);
      fetchChats(); 
    }
  } catch (e) {}
}

// ── ADMIN REPLY SYSTEM ──────────────────────────────
let adminReplyTo = null;
function setAdminReplyMode(messageText, sender) {
  adminReplyTo = { text: messageText, sender: sender };
  document.getElementById('admin-reply-sender').innerText = sender === 'admin' ? 'Me' : 'Customer';
  document.getElementById('admin-reply-text').innerText = messageText.startsWith('[IMAGE]') ? '📷 Image' : messageText;
  document.getElementById('admin-reply-preview').style.display = 'flex';
  document.getElementById('chat-input').focus();
}

function cancelAdminReply() {
  adminReplyTo = null;
  document.getElementById('admin-reply-preview').style.display = 'none';
}

function renderChatMessages(messages) {
  const container = document.getElementById('chat-messages');
  if (!container) return;
  if (!messages || !messages.length) {
    container.innerHTML = '<div class="chat-welcome"><i class="bx bx-message-dots"></i><p>Mulai percakapan baru dengan user ini.</p></div>';
    return;
  }

  container.innerHTML = messages.map(m => {
    const isAdmin = m.role === 'admin';
    const type = isAdmin ? 'message-admin' : 'message-user';
    const time = new Date(m.timestamp).toLocaleTimeString('id-ID', { hour:'2-digit', minute:'2-digit' });
    
    let text = m.message || '';
    let quoteHtml = '';
    
    if (text.startsWith('[REPLY:')) {
      const match = text.match(/^\[REPLY:([^:]+):([^\]]+)\] (.*)$/);
      if (match) {
        const [_, rSender, rText, rReal] = match;
        quoteHtml = `<div class="message-reply-quote">
          <span class="reply-quote-sender">${rSender === 'admin' ? 'Admin' : 'User'}</span>
          ${rText.startsWith('[IMAGE]') ? '📷 Image' : rText}
        </div>`;
        text = rReal;
      }
    }

    let innerContent = text;
    if (text.startsWith('[IMAGE] ')) {
        const url = text.replace('[IMAGE] ', '');
        innerContent = `<img src="${url}" class="chat-img-attachment" onclick="window.open('${url}')" onerror="this.src='https://placehold.co/200x150?text=Gambar+Tidak+Ditemukan'">`;
    }

    return `
      <div class="message-row ${isAdmin ? 'row-admin' : 'row-user'}" 
           data-text="${text.replace(/"/g, '&quot;')}" data-sender="${m.role}">
        <div class="message-bubble ${type}">
          ${quoteHtml}
          <div class="message-text">${innerContent}</div>
          <span class="message-time">${time} ${isAdmin ? '<i class="bx bx-check-double"></i>' : ''}</span>
        </div>
      </div>
    `;
  }).join('');
  
  // Add Event Listeners for Reply
  container.querySelectorAll('.message-row').forEach(row => {
    row.addEventListener('dblclick', () => {
      setAdminReplyMode(row.getAttribute('data-text'), row.getAttribute('data-sender'));
    });
    row.addEventListener('mousedown', (e) => startSwipe(e, row, row.getAttribute('data-text'), row.getAttribute('data-sender')));
  });

  setTimeout(() => { container.scrollTop = container.scrollHeight; }, 50);
}

// Swipe Simulation for Admin
let swipeStart = 0;
function startSwipe(e, el, text, sender) {
  swipeStart = e.clientX;
  const onMove = (me) => {
    const diff = swipeStart - me.clientX;
    if (diff > 20) el.style.transform = `translateX(-${Math.min(diff, 60)}px)`;
  };
  const onUp = (ue) => {
    const diff = swipeStart - ue.clientX;
    el.style.transform = '';
    if (diff > 50) setAdminReplyMode(text, sender);
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

async function sendChatMessage(imageUrl = null) {
  const input = document.getElementById('chat-input');
  let message = imageUrl ? `[IMAGE] ${imageUrl}` : input.value.trim();
  if (!message || !activeChatUserId) return;

  if (adminReplyTo) {
    message = `[REPLY:${adminReplyTo.sender}:${adminReplyTo.text}] ${message}`;
    cancelAdminReply();
  }

  if (!imageUrl) input.value = '';
  
  try {
    const res = await fetch(`${API}/chats/${activeChatUserId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message })
    }).then(r => r.json());

    if (res.success) {
      const username = document.getElementById('active-chat-user').innerText;
      openChat(activeChatUserId, username);
    }
  } catch (e) {}
}

async function uploadChatImage(input) {
  const file = input.files[0];
  if (!file || !activeChatUserId) return;

  const reader = new FileReader();
  reader.onload = async (e) => {
    const base64Image = e.target.result;
    showToast('⏳ Uploading...', 'Sedang mengirim gambar...', 'info');
    
    try {
      const res = await fetch(`${API}/chats/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64Image, fileName: file.name })
      }).then(r => r.json());

      if (res.success) {
        sendChatMessage(res.url);
      } else {
        showToast('Gagal', res.error, 'error');
      }
    } catch (err) {
      showToast('Error', 'Gagal upload gambar', 'error');
    }
  };
  reader.readAsDataURL(file);
}

function filterChatUsers() {
  const q = document.getElementById('chat-user-search').value.toLowerCase();
  const filtered = chatUsers.filter(u => u.username.toLowerCase().includes(q) || u.userId.includes(q));
  renderChatUserList(filtered);
}

function initChat() {
  const input = document.getElementById('chat-input');
  if (input) {
    input.addEventListener('keyup', (e) => {
      if (e.key === 'Enter') sendChatMessage();
    });
  }
}

// ── INIT ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initTabs();
  initCharts();
  initSSE();
  initChat();
  fetchStatus();
  fetchConfig();
  fetchAnalytics();
  fetchTunnel();
  setInterval(() => { fetchStatus(); fetchAnalytics(); fetchTunnel(); }, 8000);
});

async function resetAllTrials() {
  if (!confirm('⚠️ PERINGATAN: Ini akan menghapus seluruh riwayat trial. Semua user yang sudah pernah mencoba trial akan bisa mencobanya kembali. Lanjutkan?')) return;
  
  try {
    const res = await fetch(`${API}/trials/reset`, { method: 'POST' }).then(r => r.json());
    if (res.success) {
      showToast('✅ Success', res.message, 'success');
      fetchTrials();
    } else {
      showToast('❌ Error', res.error, 'error');
    }
  } catch (err) {
    showToast('❌ Error', 'Gagal menghubungkan ke server', 'error');
  }
}

// ── PROMO SENDER ─────────────────────────────────────
let promoImageBase64 = null;

function renderPromoButtons(buttons) {
  const container = document.getElementById('promo-buttons-container');
  if (!container) return;
  container.innerHTML = '';
  
  if (buttons.length === 0) {
    container.innerHTML = '<span style="color:var(--text-muted);font-size:0.85rem;">Belum ada custom button. Tambahkan di tab Store Buttons.</span>';
    return;
  }

  buttons.forEach(btn => {
    let emojiHtml = '';
    if (btn.emoji) {
      const match = btn.emoji.match(/<a?:[^:]+:(\d+)>/);
      if (match) emojiHtml = `<img src="https://cdn.discordapp.com/emojis/${match[1]}.png" style="width:16px;height:16px;">`;
      else emojiHtml = `<span class="emoji">${btn.emoji}</span>`;
    }

    container.innerHTML += `
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
          <input type="checkbox" class="promo-btn-cb" value="${btn.id}" data-label="${btn.label}" data-emoji='${emojiHtml}' onchange="updatePromoPreview()">
          <span>${emojiHtml} ${btn.label}</span>
      </label>
    `;
  });
}

function handlePromoImageUpload(input) {
  const file = input.files[0];
  if (!file) {
    promoImageBase64 = null;
    document.getElementById('promo-image-name').innerText = '';
    updatePromoPreview();
    return;
  }

  document.getElementById('promo-image-name').innerText = file.name;
  const reader = new FileReader();
  reader.onload = (e) => {
    promoImageBase64 = e.target.result;
    updatePromoPreview();
  };
  reader.readAsDataURL(file);
}

function updatePromoPreview() {
  const text = document.getElementById('promo-text').value;
  const everyone = document.getElementById('promo-everyone').checked;
  const previewText = document.getElementById('preview-text');
  
  // Format basic discord markdown for preview
  let formattedText = text
    .replace(/\\n/g, '<br>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/\_\_(.*?)\_\_/g, '<u>$1</u>')
    .replace(/\`(.*?)\`/g, '<span style="background:rgba(0,0,0,0.3);padding:2px 4px;border-radius:3px;font-family:monospace;">$1</span>');

  let fullContent = '';
  if (everyone) fullContent += '<span style="background:rgba(88,101,242,0.3);color:#c9cdfb;padding:0 2px;border-radius:3px;">@everyone</span><br>';
  fullContent += formattedText || '<span style="color:#80848e;">(Teks pesan)</span>';
  
  previewText.innerHTML = fullContent;

  // Image preview
  const imgContainer = document.getElementById('preview-image-container');
  const imgEl = document.getElementById('preview-image');
  if (promoImageBase64) {
    imgEl.src = promoImageBase64;
    imgContainer.style.display = 'block';
  } else {
    imgContainer.style.display = 'none';
  }

  // Buttons preview
  const btnContainer = document.getElementById('preview-buttons');
  btnContainer.innerHTML = '';
  
  const checkboxes = document.querySelectorAll('.promo-btn-cb:checked');
  let btnCount = 0;
  checkboxes.forEach(cb => {
    if (btnCount >= 5) return;
    btnContainer.innerHTML += `
      <div class="discord-preview-btn">
        ${cb.dataset.emoji} <span>${cb.dataset.label}</span> <i class='bx bx-link-external' style="font-size:12px;margin-left:4px;"></i>
      </div>
    `;
    btnCount++;
  });
}

async function sendPromoMessage() {
  const channelId = document.getElementById('promo-channel-id').value.trim();
  const text = document.getElementById('promo-text').value.trim();
  const everyone = document.getElementById('promo-everyone').checked;
  const fileInput = document.getElementById('promo-image-input');
  
  if (!channelId) return showToast('Peringatan', 'Channel ID wajib diisi!', 'warning');
  if (!text && !promoImageBase64) return showToast('Peringatan', 'Pesan atau gambar wajib diisi!', 'warning');

  const selectedButtonIds = Array.from(document.querySelectorAll('.promo-btn-cb:checked')).map(cb => cb.value);

  const btn = document.getElementById('btn-send-promo');
  const originalHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = "<i class='bx bx-loader bx-spin'></i> Mengirim...";

  try {
    const payload = {
      channelId,
      messageText: text,
      imageBase64: promoImageBase64,
      imageFileName: fileInput.files[0] ? fileInput.files[0].name : null,
      mentionEveryone: everyone,
      selectedButtonIds
    };

    const res = await fetch(`${API}/send-promo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(r => r.json());

    if (res.success) {
      showToast('Berhasil', 'Pesan promo telah dikirim ke Discord!', 'success');
      // Reset form
      document.getElementById('promo-text').value = '';
      document.getElementById('promo-everyone').checked = false;
      document.getElementById('promo-image-input').value = '';
      promoImageBase64 = null;
      document.getElementById('promo-image-name').innerText = '';
      document.querySelectorAll('.promo-btn-cb').forEach(cb => cb.checked = false);
      updatePromoPreview();
    } else {
      showToast('Gagal', res.error, 'error');
    }
  } catch (err) {
    showToast('Error', 'Gagal menghubungi server.', 'error');
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
  }
}

// ── AFFILIATES ─────────────────────────────────────────
async function fetchAffiliatesData() {
  const refreshIcon = document.getElementById('aff-refresh-icon');
  if (refreshIcon) refreshIcon.style.animation = 'spin 1s linear infinite';
  
  try {
    const res = await fetch(`${API}/affiliates/stats`).then(r => r.json());
    
    // Stats cards
    document.getElementById('total-affiliates').innerText = res.totalAffiliates || 0;
    document.getElementById('total-referrals').innerText = res.totalReferrals || 0;
    document.getElementById('total-komisi').innerText = `Rp ${(res.totalKomisi || 0).toLocaleString('id-ID')}`;
    document.getElementById('komisi-persen-input').value = res.komisiPersen || 10;

    // Leaderboard
    const lbContainer = document.getElementById('aff-leaderboard-container');
    if (!res.leaderboard || res.leaderboard.length === 0) {
      lbContainer.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; text-align:center; padding:30px;">Belum ada member yang masuk top leaderboard.</p>';
    } else {
      const rankClasses = ['gold', 'silver', 'bronze'];
      lbContainer.innerHTML = res.leaderboard.map((a, i) => {
        const rankClass = rankClasses[i] || 'normal';
        const avatarUrl = a.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(a.displayName || 'U')}&background=1e293b&color=94a3b8&size=64`;
        return `
          <div class="aff-lb-row" style="animation-delay:${i * 0.05}s;">
            <div class="aff-lb-rank ${rankClass}">${i + 1}</div>
            <img class="aff-lb-avatar" src="${avatarUrl}" alt="${a.displayName}" onerror="this.src='https://ui-avatars.com/api/?name=U&background=1e293b&color=94a3b8&size=64'">
            <div class="aff-lb-info">
              <div class="aff-lb-name">${a.displayName || a.username}${a.isBot ? ' <span style="font-size:0.65rem; padding:1px 6px; border-radius:4px; background:rgba(88,101,242,0.3); color:#7289da; font-weight:700; vertical-align:middle;">BOT</span>' : ''}</div>
              <div class="aff-lb-id">${a.userId}</div>
            </div>
            <div class="aff-lb-stats">
              <div class="aff-lb-stat"><i class='bx bx-user-plus' style="color:#10b981;"></i> ${a.totalInvites}</div>
              <div class="aff-lb-stat"><i class='bx bx-wallet' style="color:#8b5cf6;"></i> Rp ${(a.balance || 0).toLocaleString('id-ID')}</div>
            </div>
          </div>
        `;
      }).join('');
    }

    // Recent Referrals
    const refContainer = document.getElementById('aff-recent-referrals');
    if (!res.recentReferrals || res.recentReferrals.length === 0) {
      refContainer.innerHTML = '<p style="color:var(--text-muted); font-size:0.85rem; text-align:center; padding:30px;">Belum ada referral masuk.</p>';
    } else {
      refContainer.innerHTML = res.recentReferrals.map((r, i) => {
        const avatar = r.newMemberAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(r.newMemberName || 'U')}&background=1e293b&color=94a3b8&size=32`;
        const time = new Date(r.joinedAt).toLocaleString('id-ID', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' });
        return `
          <div class="aff-ref-row" style="animation-delay:${i * 0.03}s;">
            <img class="aff-ref-avatar" src="${avatar}" alt="${r.newMemberName}" onerror="this.src='https://ui-avatars.com/api/?name=U&background=1e293b&color=94a3b8&size=32'">
            <strong>${r.newMemberName}</strong>
            <span class="aff-ref-arrow"><i class='bx bx-right-arrow-alt'></i></span>
            <span style="color:var(--text-muted);">diundang oleh</span>
            <strong style="color:var(--primary);">${r.inviterName}</strong>
            <span class="aff-ref-time">${time}</span>
          </div>
        `;
      }).join('');
    }

    // All Affiliates Table
    const affBody = document.getElementById('aff-all-affiliates-body');
    if (!res.allAffiliates || res.allAffiliates.length === 0) {
      affBody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:30px;">Belum ada affiliator terdaftar.</td></tr>';
    } else {
      affBody.innerHTML = res.allAffiliates.map(a => {
        const avatar = a.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(a.displayName || 'U')}&background=1e293b&color=94a3b8&size=30`;
        return `
          <tr>
            <td>
              <div class="aff-user-cell">
                <img src="${avatar}" alt="${a.displayName}" onerror="this.src='https://ui-avatars.com/api/?name=U&background=1e293b&color=94a3b8&size=30'">
                <div>
                  <div style="font-weight:600;">${a.displayName || a.username}</div>
                  <div style="font-size:0.7rem; color:var(--text-muted); font-family:monospace;">${a.userId}</div>
                </div>
              </div>
            </td>
            <td><span class="aff-code-badge">${a.code}</span></td>
            <td><strong>${a.totalInvites}</strong> <span style="color:var(--text-muted);">orang</span></td>
            <td style="color:#10b981; font-weight:600;">Rp ${(a.balance || 0).toLocaleString('id-ID')}</td>
            <td style="color:#8b5cf6; font-weight:600;">Rp ${(a.totalEarned || 0).toLocaleString('id-ID')}</td>
          </tr>
        `;
      }).join('');
    }

    fetchWithdrawalsData();
    fetchAffiliatesLogs();
  } catch (e) {
    showToast('Error', 'Gagal memuat data afiliasi.', 'error');
    console.error(e);
  } finally {
    if (refreshIcon) refreshIcon.style.animation = 'none';
  }
}

async function fetchAffiliatesLogs() {
  try {
    const logs = await fetch(`${API}/affiliates/logs`).then(r => r.json());
    const logsContainer = document.getElementById('affiliate-logs');
    if (!logs || logs.length === 0) {
      logsContainer.innerHTML = '<p style="color:var(--text-muted); font-size:0.9rem;">Belum ada aktivitas...</p>';
      return;
    }

    logsContainer.innerHTML = '';
    logs.reverse().forEach(log => appendAffiliateLog(log, false));
    logsContainer.scrollTop = logsContainer.scrollHeight; // Scroll to bottom
  } catch (e) {
    console.error('Failed to fetch affiliate logs', e);
  }
}

function appendAffiliateLog(log, animate = true) {
  const container = document.getElementById('affiliate-logs');
  const placeholder = container.querySelector('p');
  if (placeholder) placeholder.remove();

  const el = document.createElement('div');
  el.className = 'aff-log-entry' + (log.action === 'COMMISSION' ? ' commission' : '');
  if (!animate) el.style.animation = 'none';

  const time = new Date(log.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  el.innerHTML = '<span class="log-time">[' + time + ']</span> <strong>' + log.action + '</strong>: ' + log.details;

  container.appendChild(el);
  if (animate) container.scrollTop = container.scrollHeight;
}

async function saveKomisiSettings() {
  const btn = document.querySelector('#komisi-persen-input').nextElementSibling;
  const persen = document.getElementById('komisi-persen-input').value;
  
  if (persen < 0 || persen > 100) return showToast('Error', 'Persentase harus antara 0-100', 'warning');
  
  btn.disabled = true;
  btn.innerText = '...';
  
  try {
    const res = await fetch(`${API}/affiliates/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ komisiPersen: parseInt(persen) })
    }).then(r => r.json());

    if (res.success) {
      showToast('Berhasil', 'Pengaturan komisi disimpan', 'success');
    }
  } catch (e) {
    showToast('Error', 'Gagal menyimpan pengaturan', 'error');
  } finally {
    btn.disabled = false;
    btn.innerText = 'Simpan';
  }
}

// ── WITHDRAWALS MANAGEMENT ──────────────────────────────
async function fetchWithdrawalsData() {
  try {
    const res = await fetch(`${API}/withdrawals`).then(r => r.json());
    const tbody = document.getElementById('aff-withdrawals-body');
    
    if (!res || res.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center; color:var(--text-muted);">Belum ada data penarikan komisi.</td></tr>';
      return;
    }
    
    tbody.innerHTML = res.map(wd => {
      const avatar = wd.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(wd.username || 'U')}&background=1e293b&color=94a3b8&size=30`;
      
      let statusBadge = '';
      let actionBtn = '';
      if (wd.status === 'pending') {
        statusBadge = `<span style="padding:4px 8px; border-radius:4px; background:rgba(245,158,11,0.2); color:#f59e0b; font-size:0.75rem; font-weight:600;">PENDING</span>`;
        actionBtn = `
          <div style="display:flex; gap:8px;">
            <button class="btn btn-primary" style="padding:6px 12px; font-size:0.8rem;" onclick="openWdApprovalModal('${wd.withdrawalId}')">Approve</button>
            <button class="btn btn-danger" style="padding:6px 12px; font-size:0.8rem; background:#ef4444; border:none; color:white; border-radius:6px; cursor:pointer;" onclick="rejectWd('${wd.withdrawalId}')">Tolak</button>
          </div>
        `;
      } else if (wd.status === 'rejected') {
        statusBadge = `<span style="padding:4px 8px; border-radius:4px; background:rgba(239,68,68,0.2); color:#ef4444; font-size:0.75rem; font-weight:600;">REJECTED</span>`;
        actionBtn = `<span style="color:var(--text-muted); font-size:0.8rem;">Ditolak</span>`;
      } else {
        statusBadge = `<span style="padding:4px 8px; border-radius:4px; background:rgba(16,185,129,0.2); color:#10b981; font-size:0.75rem; font-weight:600;">APPROVED</span>`;
        actionBtn = `<a href="${wd.proofUrl}" target="_blank" style="color:#3b82f6; font-size:0.8rem; text-decoration:none;"><i class='bx bx-link-external'></i> Lihat Bukti</a>`;
      }

      return `
        <tr>
          <td style="font-family:monospace; font-size:0.8rem; color:var(--text-muted);">${wd.withdrawalId.slice(0, 8)}</td>
          <td>
            <div class="aff-user-cell">
              <img src="${avatar}" alt="${wd.username}" onerror="this.src='https://ui-avatars.com/api/?name=U&background=1e293b&color=94a3b8&size=30'">
              <div>
                <div style="font-weight:600;">${wd.username}</div>
                <div style="font-size:0.7rem; color:var(--text-muted); font-family:monospace;">${wd.userId}</div>
              </div>
            </div>
          </td>
          <td style="font-weight:600;">Rp ${(wd.amount || 0).toLocaleString('id-ID')}</td>
          <td><code style="background:var(--bg-card); padding:2px 6px; border-radius:4px;">${wd.bankDetails}</code></td>
          <td>${statusBadge}</td>
          <td>${actionBtn}</td>
        </tr>
      `;
    }).join('');
  } catch (e) {
    console.error('Failed to fetch withdrawals:', e);
  }
}

function openWdApprovalModal(id) {
  document.getElementById('wd-approval-id').value = id;
  document.getElementById('wd-proof-image').value = '';
  openModal('wd-approval-modal');
}

document.getElementById('wd-approval-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('wd-approval-id').value;
  const fileInput = document.getElementById('wd-proof-image');
  const btn = document.getElementById('btn-submit-wd');
  
  if (!fileInput.files[0]) return showToast('Error', 'Silakan pilih gambar bukti transfer.', 'warning');
  
  btn.disabled = true;
  btn.innerText = 'Mengirim...';
  
  const formData = new FormData();
  formData.append('proof', fileInput.files[0]);
  
  try {
    const res = await fetch(`${API}/withdrawals/${id}/approve`, {
      method: 'POST',
      body: formData
    }).then(r => r.json());
    
    if (res.success) {
      showToast('Berhasil', 'Withdrawal telah disetujui dan user telah menerima notifikasi DM.', 'success');
      closeModal('wd-approval-modal');
      fetchWithdrawalsData();
      fetchAffiliatesData(); // refresh user balance & leaderboard if needed
    } else {
      showToast('Error', res.error || 'Gagal memproses withdrawal', 'error');
    }
  } catch (err) {
    console.error(err);
    showToast('Error', 'Terjadi kesalahan sistem.', 'error');
  } finally {
    btn.disabled = false;
    btn.innerText = 'Konfirmasi & Kirim DM';
  }
});

async function rejectWd(id) {
  if (!confirm('Apakah Anda yakin ingin menolak withdrawal ini? Saldo akan dikembalikan ke user.')) return;
  try {
    const res = await fetch(`${API}/withdrawals/${id}/reject`, { method: 'POST' }).then(r => r.json());
    if (res.success) {
      showToast('Berhasil', 'Withdrawal ditolak dan saldo telah dikembalikan.', 'success');
      fetchWithdrawalsData();
      fetchAffiliatesData(); // refresh user balance
    } else {
      showToast('Error', res.error || 'Gagal menolak withdrawal', 'error');
    }
  } catch (err) {
    console.error(err);
    showToast('Error', 'Terjadi kesalahan sistem.', 'error');
  }
}

// ── REPORTED CHATS ─────────────────────────────────────────

async function loadReports() {
  const tbody = document.getElementById('reports-table-body');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;">Memuat data laporan...</td></tr>';

  try {
    const res = await fetch(`${API}/admin/reports`);
    if (!res.ok) throw new Error('Gagal mengambil laporan');
    const reports = await res.json();

    if (!reports || reports.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;">Tidak ada laporan komentar yang menunggu.</td></tr>';
      return;
    }

    tbody.innerHTML = reports.map(r => `
      <tr>
        <td>${new Date(r.createdAt).toLocaleString('id-ID')}</td>
        <td>${r.reporterId}</td>
        <td><strong>@${r.reportedUsername}</strong><br><small>${r.reportedUserId}</small></td>
        <td><span class="badge" style="background:#ef4444; color:#fff; padding: 4px 8px; border-radius: 4px;">${r.reason}</span></td>
        <td style="max-width:300px; white-space:pre-wrap; font-size:0.85rem;">${r.content}</td>
        <td>
          <button class="btn btn-sm btn-outline" style="color:#ef4444; border-color:#ef4444; margin-right:5px; margin-bottom:5px;" onclick="deleteReportedComment('${r.commentId}')"><i class='bx bx-trash'></i> Hapus</button>
          <button class="btn btn-sm btn-outline" style="color:#f59e0b; border-color:#f59e0b; margin-right:5px; margin-bottom:5px;" onclick="timeoutUserPrompt('${r.reportedUserId}')"><i class='bx bx-time'></i> Timeout</button>
          <button class="btn btn-sm btn-outline" onclick="resolveReport('${r.id}')"><i class='bx bx-check'></i> Abaikan</button>
        </td>
      </tr>
    `).join('');
    
    // Update badge count
    const badge = document.getElementById('nav-badge-reports');
    if (badge) {
      badge.innerText = reports.length;
      badge.style.display = reports.length > 0 ? 'inline-block' : 'none';
    }
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:#ef4444;">Error: ${e.message}</td></tr>`;
  }
}

async function resolveReport(id) {
  if (!confirm("Abaikan laporan ini?")) return;
  try {
    const res = await fetch(`${API}/admin/reports/` + id + '/resolve', { method: 'POST' });
    if (res.ok) {
      showToast('Laporan diabaikan', 'Laporan telah dihapus dari antrean.', 'success');
      loadReports();
    }
  } catch(e) { showToast('Error', 'Gagal mengabaikan laporan', 'error'); }
}

async function deleteReportedComment(commentId) {
  if (!confirm("Hapus komentar ini beserta semua balasannya?")) return;
  try {
    const res = await fetch(`${API}/admin/comments/` + commentId, { method: 'DELETE' });
    if (res.ok) {
      showToast('Berhasil', 'Komentar berhasil dihapus', 'success');
      loadReports();
    }
  } catch(e) { showToast('Error', 'Error menghapus komentar', 'error'); }
}

function timeoutUserPrompt(userId) {
  const duration = prompt("Berapa lama user ini dilarang berkomentar?\\nKetik '1' untuk 1 Jam\\nKetik '24' untuk 24 Jam\\nKetik '-1' untuk Permanen", "24");
  if (!duration) return;
  
  const hours = parseInt(duration);
  if (isNaN(hours)) return alert("Masukkan angka yang valid!");

  fetch(`${API}/admin/timeout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId, durationHours: hours })
  }).then(res => res.json()).then(data => {
    if (data.success) {
      showToast('Berhasil', 'User berhasil di-timeout!', 'success');
    } else {
      showToast('Error', 'Gagal timeout', 'error');
    }
  }).catch(e => showToast('Error', 'Terjadi kesalahan jaringan', 'error'));
}
