// The app creates the sheet so the existing drive.file grant covers it on other devices.
const mealLogTitle = 'Hypertrophy Lab Meal Log';
const mealExtra = [
  ['Carbs_g','carbs','Carbs'], ['Sugar_g','sugar','Sugar'],
  ['Fat_g','fat','Fat'], ['SaturatedFat_g','saturatedFat','Saturated fat'],
  ['Fiber_g','fiber','Fiber'], ['Salt_g','salt','Salt']
];
const mealRequired = ['Date', 'Meal', 'Description', 'Calories', 'Protein_g'];
const mealColumns = [...mealRequired, ...mealExtra.map(x => x[0])];
const mealNumber = x => Math.round(x * 10) / 10;
function mealDetails(rows) {
  return '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:12px">' +
    mealExtra.map(([,key,label]) => {
      const known = rows.filter(r => Number.isFinite(r[key]));
      const amount = known.length ? mealNumber(known.reduce((a,r) => a + r[key], 0)) + ' g' : '—';
      return '<div><small>' + label + '</small><br><strong>' + amount + '</strong>' + (known.length && known.length < rows.length ? ' <small>(partial)</small>' : '') + '</div>';
    }).join('') + '</div>';
}
const mealSheetType = 'application/vnd.google-apps.spreadsheet';
const mealLog = { account: '', id: '', rows: [], busy: false, status: '', loaded: false, skipped: 0 };
let mealDay = '';
let mealRequest = 0;

function resetNutrition() {
  mealRequest++;
  Object.assign(mealLog, { account: '', id: '', rows: [], busy: false, status: '', loaded: false, skipped: 0 });
  mealDay = '';
}

function istanbulDay(date = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

// Drive exports the first sheet as CSV, including quoted commas and multiline descriptions.
function mealTable(csv) {
  const table = [];
  let row = [], field = '', quoted = false;
  csv = csv.replace(/^\uFEFF/, '');
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') {
      if (quoted && csv[i + 1] === '"') { field += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && ch === ',') { row.push(field); field = ''; }
    else if (!quoted && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && csv[i + 1] === '\n') i++;
      row.push(field); table.push(row); row = []; field = '';
    } else field += ch;
  }
  if (quoted) throw Error('The meal sheet contains an incomplete quoted field.');
  row.push(field); table.push(row);
  const headers = table.shift().map(x => x.trim());
  const indices = mealRequired.map(x => headers.indexOf(x));
  if (indices.includes(-1)) throw Error('Check the meal sheet headers: ' + mealRequired.join(', '));
  const rows = [];
  let skipped = 0;
  for (const fields of table) {
    if (fields.every(x => !x.trim())) continue;
    const [date, meal, description, calories, protein] = indices.map(i => (fields[i] || '').trim());
    const numeric = x => /^\d+(?:[.,]\d+)?$/.test(x) && Number.isFinite(Number(x.replace(',', '.')));
    if (!calendarParse(date) || !numeric(calories) || !numeric(protein)) { skipped++; continue; }
    const extras = Object.fromEntries(mealExtra.map(([column,key]) => {
      const v = (fields[headers.indexOf(column)] || '').trim();
      return [key, numeric(v) ? Number(v.replace(',', '.')) : null];
    }));
    rows.push({ date, meal, description, calories: Number(calories.replace(',', '.')), protein: Number(protein.replace(',', '.')), ...extras });
  }
  return { rows, skipped };
}

async function createMealSheet() {
  const boundary = 'meal_' + uid();
  const metadata = { name: mealLogTitle, mimeType: mealSheetType, appProperties: { hypertrophyLab: 'nutrition' } };
  const body = ['--' + boundary, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
    '--' + boundary, 'Content-Type: text/csv; charset=UTF-8', '', mealColumns.join(','), '--' + boundary + '--', ''].join('\r\n');
  return driveFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body
  });
}

async function loadNutrition(create = false) {
  if (mealLog.account !== cloud.accountId) resetNutrition();
  if (mealLog.busy || !driveReady()) return;
  const request = ++mealRequest;
  mealLog.account = cloud.accountId;
  mealLog.busy = true;
  mealLog.status = '';
  if (page === 'Nutrition') render();
  try {
    const matches = await driveList("trashed = false and mimeType = '" + mealSheetType + "' and appProperties has { key='hypertrophyLab' and value='nutrition' }", 'id');
    if (request !== mealRequest) return;
    if (matches.length > 1) throw Error('Multiple meal logs found. Keep the intended sheet and move the unused duplicate to Trash in Drive.');
    const sheet = matches[0] || (create && await createMealSheet());
    if (request !== mealRequest) return;
    if (!sheet) {
      Object.assign(mealLog, { id: '', rows: [], skipped: 0, loaded: true });
      return;
    }
    mealLog.id = sheet.id;
    const response = await fetch(DRIVE_API + '/files/' + encodeURIComponent(sheet.id) + '/export?mimeType=text%2Fcsv', {
      headers: { Authorization: 'Bearer ' + driveToken }, cache: 'no-store'
    });
    if (response.status === 401) { clearDriveSession(); throw Error('Google authorization expired. Reconnect in Settings.'); }
    if (!response.ok) throw Error('Could not read the meal log (' + response.status + '). Try Refresh.');
    const parsed = mealTable(await response.text());
    if (request === mealRequest) Object.assign(mealLog, parsed, { loaded: true });
  } catch (error) {
    if (request === mealRequest) { mealLog.status = error.message; mealLog.loaded = false; }
  } finally {
    if (request === mealRequest) { mealLog.busy = false; if (page === 'Nutrition') render(); }
  }
}

function chooseMealDay(date) {
  if (!calendarParse(date)) return;
  mealDay = date;
  render();
}

function mealCalendar(date, totals) {
  const month = date.slice(0, 7);
  const first = calendarParse(month + '-01');
  const title = first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const move = n => calendarISO(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + n, 1)));
  let cells = ['M','T','W','T','F','S','S'].map(d => '<small>' + d + '</small>').join('');
  cells += '<span></span>'.repeat((first.getUTCDay() + 6) % 7);
  for (let d = first; calendarISO(d).startsWith(month); d = calendarAdd(d, 1)) {
    const key = calendarISO(d), logged = totals.has(key);
    cells += `<button style="padding:2px;min-height:40px" class="${key === date ? 'primary' : ''}" aria-pressed="${key === date}" aria-label="${key}${logged ? ', meals logged' : ''}" onclick="chooseMealDay('${key}')">${d.getUTCDate()}${logged ? '•' : ''}</button>`;
  }
  return `<section class="card"><div class="row between"><button aria-label="Previous month" onclick="chooseMealDay('${move(-1)}')">‹</button><strong>${title}</strong><button aria-label="Next month" onclick="chooseMealDay('${move(1)}')">›</button></div><div style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px;text-align:center;margin:12px 0">${cells}</div><div class="row between"><small>• Meals logged</small><button onclick="chooseMealDay(istanbulDay())">Today</button></div></section>`;
}

function nutritionPage() {
  const heading = '<h2>Nutrition</h2>';
  if (!driveReady()) return heading + '<div class="card"><h3>Connect your meal log</h3><p>Connect Google Drive in Settings, then return to Nutrition.</p><button class="primary" onclick="go(\'Settings\')">Open Settings</button></div>';
  if (mealLog.account !== cloud.accountId) resetNutrition();
  const refresh = '<button onclick="loadNutrition()"' + (mealLog.busy ? ' disabled' : '') + '>' + (mealLog.busy ? 'Loading…' : 'Refresh') + '</button>';
  const sheetLink = mealLog.id ? `<a style="color:var(--accent)" href="https://docs.google.com/spreadsheets/d/${encodeURIComponent(mealLog.id)}/edit" target="_blank" rel="noopener">Open meal sheet</a>` : '';
  if (mealLog.status) return heading + `<div class="card" role="status"><p>${esc(mealLog.status)}</p>${refresh} ${sheetLink}</div>`;
  if (!mealLog.loaded) return heading + '<div class="card">' + refresh + '</div>';
  if (!mealLog.id) return heading + `<div class="card"><h3>Start your meal log</h3><p>Create a private Google Sheet for meals logged from your photos.</p><button class="primary" onclick="loadNutrition(true)" ${mealLog.busy ? 'disabled' : ''}>Create private meal log</button></div>`;
  const date = mealDay || istanbulDay();
  const totals = new Map();
  for (const m of mealLog.rows) {
    const sum = totals.get(m.date) || { calories: 0, protein: 0 };
    sum.calories += m.calories; sum.protein += m.protein; totals.set(m.date, sum);
  }
  const meals = mealLog.rows.filter(m => m.date === date);
  const total = totals.get(date);
  const start = calendarISO(calendarAdd(calendarParse(date), -6));
  const week = [...totals].filter(([day]) => day >= start && day <= date);
  const avg = k => Math.round(week.reduce((sum, entry) => sum + entry[1][k], 0) / week.length);
  const summary = total ? `<div class="stat">${Math.round(total.calories)} kcal</div><strong>${mealNumber(total.protein)} g protein</strong>${mealDetails(meals)}<small>Estimated values · — means not recorded</small>` : '<p>No meals logged for this day.</p>';
  const entries = meals.map(m => `<div class="card"><h3>${esc(m.meal || 'Meal')}</h3><p>${esc(m.description)}</p><strong>${m.calories} kcal · ${m.protein} g protein</strong>${mealDetails([m])}</div>`).join('');
  return heading + `<div class="row between">${sheetLink}${refresh}</div>${mealLog.skipped ? '<p role="status">Excluded incomplete or invalid rows: ' + mealLog.skipped + '. Check dates (YYYY-MM-DD), calories and protein.</p>' : ''}<section class="card hero"><h3>${date === istanbulDay() ? 'Today' : date} · Türkiye time</h3>${summary}</section>${entries}${mealCalendar(date, totals)}${week.length ? '<section class="card"><h3>7-day average</h3><p>' + avg('calories') + ' kcal · ' + avg('protein') + ' g protein per logged day</p><small>' + week.length + ' of 7 days logged through ' + date + '</small></section>' : ''}<p class="muted">Send a meal photo in ChatGPT and ask to log it in “Hypertrophy Lab Meal Log”. Refresh here to see estimates and corrections. Additional nutrition fields: carbohydrates, sugar, total fat, saturated fat, fiber and salt.</p>`;
}
