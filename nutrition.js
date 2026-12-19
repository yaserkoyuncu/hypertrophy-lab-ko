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
const mealLog = { account: '', id: '', rows: [], busy: false, status: '', loaded: false, lastRead: 0, skipped: 0, incomplete: new Set(), daySaving: false, dayError: '' };
let mealDay = '';
let mealRequest = 0;

function resetNutrition() {
  mealRequest++;
  Object.assign(mealLog, { account: '', id: '', rows: [], busy: false, status: '', loaded: false, lastRead: 0, skipped: 0, incomplete: new Set(), daySaving: false, dayError: '' });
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

// Private, app-owned date markers use the existing Drive file scope.
async function mealDayMarkers(sheetId, date = '') {
  const q = "trashed = false and appProperties has { key='hypertrophyLab' and value='nutritionIncomplete' } and appProperties has { key='mealSheet' and value='" + sheetId + "' }" + (date ? " and appProperties has { key='mealDate' and value='" + date + "' }" : '');
  const files = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({q,fields:'nextPageToken,files(id,appProperties)',pageSize:'100',spaces:'drive'});
    if (pageToken) params.set('pageToken',pageToken);
    const result = await driveFetch(DRIVE_API+'/files?'+params);
    files.push(...(result.files || []));
    pageToken = result.nextPageToken || '';
  } while (pageToken);
  return files.filter(f => calendarParse(f.appProperties?.mealDate));
}
async function setMealDayIncomplete(date, incomplete) {
  if (!calendarParse(date) || !mealLog.id || !mealLog.loaded || mealLog.busy || mealLog.daySaving || !driveReady()) return;
  const request = mealRequest, sheet = mealLog.id, account = mealLog.account;
  const current = () => request === mealRequest && account === cloud.accountId && sheet === mealLog.id;
  mealLog.daySaving = true;
  mealLog.dayError = '';
  if (page === 'Nutrition') render();
  try {
    const markers = await mealDayMarkers(sheet,date);
    if (!current()) return;
    if (incomplete && !markers.length) {
      const folder = await backupFolder();
      if (!current()) return;
      await driveFetch(DRIVE_API+'/files?fields=id',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:'Incomplete nutrition day '+date,mimeType:'application/octet-stream',parents:[folder],appProperties:{hypertrophyLab:'nutritionIncomplete',mealSheet:sheet,mealDate:date}})
      });
    } else if (!incomplete) {
      for (const marker of markers) {
        if (!current()) return;
        await driveFetch(DRIVE_API+'/files/'+encodeURIComponent(marker.id)+'?fields=id,trashed',{
          method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:true})
        });
      }
    }
    if (current()) {
      const actual = await mealDayMarkers(sheet,date);
      if (current()) {
        if (actual.length) mealLog.incomplete.add(date); else mealLog.incomplete.delete(date);
        if (!!actual.length !== incomplete) mealLog.dayError = 'Day status changed on another device. Please refresh and try again.';
      }
    }
  } catch (e) {
    if (current()) {
      mealLog.dayError = 'Could not confirm day status. Refresh before using averages. ' + e.message;
      mealLog.loaded = false;
    }
  } finally {
    if (current()) { mealLog.daySaving = false; if (page === 'Nutrition') render(); }
  }
}
async function loadNutrition(create = false) {
  if (mealLog.account !== cloud.accountId) resetNutrition();
  if (mealLog.busy || mealLog.daySaving || !driveReady()) return;
  const request = ++mealRequest;
  mealLog.account = cloud.accountId;
  mealLog.busy = true;
  mealLog.status = ''; mealLog.dayError = '';
  if (page === 'Nutrition') render();
  try {
    const matches = await driveList("trashed = false and mimeType = '" + mealSheetType + "' and appProperties has { key='hypertrophyLab' and value='nutrition' }", 'id');
    if (request !== mealRequest) return;
    if (matches.length > 1) throw Error('Multiple meal logs found. Keep the intended sheet and move the unused duplicate to Trash in Drive.');
    const sheet = matches[0] || (create && await createMealSheet());
    if (request !== mealRequest) return;
    if (!sheet) {
      Object.assign(mealLog, { id: '', rows: [], skipped: 0, incomplete: new Set(), loaded: true, lastRead: 0 });
      return;
    }
    if (!driveReady()) throw Error('Drive paused. Reconnect to refresh.');
    const token = driveToken;
    const response = await fetch(DRIVE_API + '/files/' + encodeURIComponent(sheet.id) + '/export?mimeType=text%2Fcsv', {
      headers: { Authorization: 'Bearer ' + token }, cache: 'no-store'
    });
    if (request !== mealRequest) return;
    if (response.status === 401) { expireDriveSession(token); throw Error('Google access expired. Reconnect to refresh.'); }
    if (!response.ok) throw Error('Could not read the meal log (' + response.status + '). Try Refresh.');
    const parsed = mealTable(await response.text());
    if (request !== mealRequest) return;
    const markers = await mealDayMarkers(sheet.id);
    if (request === mealRequest) Object.assign(mealLog, parsed, { id: sheet.id, loaded: true, lastRead: Date.now(), incomplete: new Set(markers.map(f=>f.appProperties.mealDate)) });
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
    const key = calendarISO(d), logged = totals.has(key), partial = mealLog.incomplete.has(key);
    cells += `<button style="padding:2px;min-height:40px" class="${key === date ? 'primary' : ''}" aria-pressed="${key === date}" aria-label="${key}${partial ? ', incomplete day' : logged ? ', meals logged' : ''}" onclick="chooseMealDay('${key}')">${d.getUTCDate()}${partial ? '◐' : logged ? '•' : ''}</button>`;
  }
  return `<section class="card"><div class="row between"><button aria-label="Previous month" onclick="chooseMealDay('${move(-1)}')">‹</button><strong>${title}</strong><button aria-label="Next month" onclick="chooseMealDay('${move(1)}')">›</button></div><div style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px;text-align:center;margin:12px 0">${cells}</div><div class="row between"><small>• Logged · ◐ Incomplete (excluded)</small><button onclick="chooseMealDay(istanbulDay())">Today</button></div></section>`;
}

function nutritionPage() {
  const heading = '<h2>Nutrition</h2>';
  if (mealLog.account !== cloud.accountId) resetNutrition();
  if (!cloud.clientId) return heading + '<div class="card"><h3>Set up your meal log</h3><p>Add your Google client ID in Settings to get started.</p><button class="primary" onclick="go(\'Settings\')">Open Settings</button></div>';
  const paused = !driveReady();
  // Only reuse meals already in memory for this account. Never save a second copy on disk.
  if (paused && !mealLog.lastRead) return heading + '<p class="muted">Connect Drive above to load your private meal log.</p>';
  const refresh = paused ? '<small>Read-only · Last updated ' + esc(new Date(mealLog.lastRead).toLocaleString()) + '</small>' :
    '<button onclick="loadNutrition()"' + (mealLog.busy || mealLog.daySaving ? ' disabled' : '') + '>' + (mealLog.busy ? 'Loading…' : 'Refresh') + '</button>';
  const sheetLink = mealLog.id ? `<a style="color:var(--accent)" href="https://docs.google.com/spreadsheets/d/${encodeURIComponent(mealLog.id)}/edit" target="_blank" rel="noopener">Open meal sheet</a>` : '';
  if (!paused && mealLog.status) return heading + `<div class="card" role="status"><p>${esc(mealLog.status)}</p>${refresh} ${sheetLink}</div>`;
  if (!paused && !mealLog.loaded) return heading + '<div class="card">' + (mealLog.dayError ? '<p role="alert">'+esc(mealLog.dayError)+'</p>' : '') + refresh + '</div>';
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
  const loggedWeek = [...totals].filter(([day]) => day >= start && day <= date);
  const week = loggedWeek.filter(([day]) => !mealLog.incomplete.has(day));
  const excluded = loggedWeek.length - week.length;
  const incomplete = mealLog.incomplete.has(date);
  const dayControl = paused ? '<small>' + (mealLog.dayError ? esc(mealLog.dayError) : incomplete ? 'Incomplete day · excluded from averages' : 'Reconnect Drive to update this day.') + '</small>' : `<label class="row" style="margin-top:12px"><input type="checkbox" style="width:22px;min-height:22px;accent-color:var(--accent)" ${incomplete?'checked':''} ${mealLog.busy||mealLog.daySaving?'disabled':''} onchange="setMealDayIncomplete('${date}',this.checked)"> Incomplete day — exclude from averages</label><small>${mealLog.daySaving?'Saving day status…':incomplete?'Excluded from averages. Logged meals are kept.':'Logged days are included unless marked incomplete.'}</small>${mealLog.dayError?'<p role="alert">'+esc(mealLog.dayError)+'</p>':''}`;
  const avg = k => Math.round(week.reduce((sum, entry) => sum + entry[1][k], 0) / week.length);
  const summary = total ? `<div class="stat">${Math.round(total.calories)} kcal</div><strong>${mealNumber(total.protein)} g protein</strong>${mealDetails(meals)}<small>Estimated values · — means not recorded</small>` : '<p>No meals logged for this day.</p>';
  const entries = meals.map(m => `<div class="card"><h3>${esc(m.meal || 'Meal')}</h3><p>${esc(m.description)}</p><strong>${m.calories} kcal · ${m.protein} g protein</strong>${mealDetails([m])}</div>`).join('');
  return heading + `<div class="row between">${sheetLink}${refresh}</div>${mealLog.skipped ? '<p role="status">Excluded incomplete or invalid rows: ' + mealLog.skipped + '. Check dates (YYYY-MM-DD), calories and protein.</p>' : ''}<section class="card hero"><h3>${date === istanbulDay() ? 'Today' : date} · Türkiye time</h3>${summary}${dayControl}</section>${entries}${mealCalendar(date, totals)}<section class="card"><h3>7-day average</h3>${week.length ? '<p>'+avg('calories')+' kcal · '+avg('protein')+' g protein per included day</p>' : '<p>No eligible logged days in this period.</p>'}<small>${week.length} included of 7 days · ${excluded} incomplete logged day(s) excluded · through ${date}</small></section><p class="muted">Send a meal photo in ChatGPT and ask to log it in “Hypertrophy Lab Meal Log”. Refresh here to see estimates and corrections. Additional nutrition fields: carbohydrates, sugar, total fat, saturated fat, fiber and salt.</p>`;
}
