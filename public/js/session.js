const TOKEN_KEY = 'iivent_token';
const USER_KEY = 'iivent_user';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function getUser() {
  try {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setSession(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function formatMoney(cents) {
  return `₦${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function renderNav(container) {
  if (!container) return;
  const user = getUser();

  container.className = 'nav';
  container.innerHTML = `
    <a class="nav-brand" href="/index.html">iivent</a>
    <nav class="nav-links" aria-label="Main">
      <a href="/index.html">Events</a>
      <a href="/tickets.html">My Tickets</a>
      <a href="/organizer.html">Organizer Dashboard</a>
    </nav>
    <div class="nav-user" id="nav-user"></div>
  `;

  const userEl = container.querySelector('#nav-user');
  if (user) {
    const label = document.createElement('span');
    label.textContent = `${user.name} (${user.role})`;
    const logoutBtn = document.createElement('button');
    logoutBtn.type = 'button';
    logoutBtn.className = 'secondary small';
    logoutBtn.textContent = 'Log out';
    logoutBtn.addEventListener('click', () => {
      clearSession();
      window.location.href = '/login.html';
    });
    userEl.append(label, logoutBtn);
  } else {
    const loginLink = document.createElement('a');
    loginLink.href = '/login.html';
    loginLink.className = 'btn small';
    loginLink.textContent = 'Log in';
    userEl.append(loginLink);
  }
}
