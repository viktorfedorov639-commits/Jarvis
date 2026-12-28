// Оформление данных игры (датамайн) в текст для Jarvis: сначала главное с русскими подписями,
// затем ВСЕ остальные параметры «путь = значение» (без звуков, эффектов и моделей) — чтобы нейросеть
// могла ответить на любой вопрос о ракете, снаряде, броне или модуле так же подробно, как рентген в игре.
const LIMIT = 24000; // символов на ответ — чтобы не переполнить запрос к нейросети

// Шум: звук, визуальные эффекты, модели, анимация, служебные пресеты физики попадания.
const NOISE = /(^|\.)(fx|[a-z]*fx[a-z]*|[a-z]*effect[a-z]*|sound[a-z_]*|sfx[a-z]*|mesh|model|[a-z]*animation[a-z]*|visual|trace[a-z]*|icon[a-z]*|emitter|flash|smoke[a-z0-9]*|haze[a-z]*|decal[a-z]*|[a-z]*preset|offsetfordemonstration|rollfordemonstration|bombcart|helicoptergroup|explosionpatchradius|rendinstdamageradius|visualshatters[a-z]*offset|shellcollision|collisions|tracepattern|guidancesfx|endsmokeviscosity|fresnel)(\.|$|\[)/i;
const PID = /guidanceautopilot\.(pid\d|timetogain\d)/i;

function flatten(o, p = '', out = []) {
  if (Array.isArray(o)) {
    if (o.every((x) => x === null || typeof x !== 'object')) out.push([p, JSON.stringify(o)]);
    else o.forEach((x, i) => flatten(x, `${p}[${i}]`, out));
  } else if (o && typeof o === 'object') {
    for (const k of Object.keys(o)) flatten(o[k], p ? `${p}.${k}` : k, out);
  } else out.push([p, typeof o === 'string' ? o : JSON.stringify(o)]);
  return out;
}

// Округление без потери малых значений (0.015 не превращается в 0.01).
const num = (v, d = 2) => (typeof v !== 'number' ? v : Math.abs(v) >= 1 || v === 0 ? +v.toFixed(d) : +v.toPrecision(4));
const yes = (v) => (v === true ? 'да' : v === false ? 'нет' : v);

// Подписи для параметров (суффикс пути → подпись, преобразование).
const LABELS = [
  ['mass', 'Масса, кг'], ['massEnd', 'Масса после выгорания топлива, кг'], ['caliber', 'Калибр, мм', (v) => num(v * 1000, 1)],
  ['length', 'Длина, м'], ['bulletType', 'Тип'], ['guidanceType', 'Тип наведения'],
  ['explosiveType', 'Тип ВВ'], ['explosiveMass', 'Масса ВВ, кг'], ['warheadMass', 'Масса БЧ, кг'],
  ['timeFire', 'Время работы двигателя, с'], ['force', 'Тяга двигателя (force)'], ['timeFire1', 'Время работы 2-го режима двигателя, с'], ['force1', 'Тяга 2-го режима (force1)'],
  ['machMax', 'Макс. скорость, М'], ['endSpeed', 'Макс. скорость полёта, м/с'], ['speed', 'Начальная скорость, м/с'], ['startSpeed', 'Скорость схода, м/с'],
  ['loadFactorMax', 'Макс. перегрузка, G'], ['maxDistance', 'Макс. дальность полёта, м'], ['rangeMax', 'Макс. дальность пуска, м'], ['minDistance', 'Мин. дальность, м'],
  ['timeLife', 'Время жизни (самоликвидация), с'], ['Cx', 'Коэффициент лобового сопротивления'], ['dragCx', 'Коэффициент сопротивления'],
  ['guidance.workTime', 'Время работы системы наведения, с'], ['guidance.warmUpTime', 'Время подготовки ГСН, с'], ['guidance.uncageBeforeLaunch', 'Разарретирование ГСН до пуска', yes],
  ['guidance.lockDistance', 'Дальность захвата цели, м'], ['guidance.breakLockMaxTime', 'Удержание цели после срыва, с'], ['guidance.lockAfterLaunch', 'Захват после пуска (LOAL)', yes],
  ['guidance.inertialNavigation', 'Инерциальная навигация', yes], ['inertialGuidance.datalink', 'Радиокоррекция (датлинк)', yes], ['inertialGuidance.inertialNavigationDriftSpeed', 'Дрейф инерциалки, м/с'],
  ['opticalSeeker.rangeBand0', 'ИК-ГСН: дальность захвата в заднюю полусферу (по соплу), м'], ['opticalSeeker.rangeBand1', 'ИК-ГСН: всеракурсная дальность захвата, м'],
  ['opticalSeeker.rangeBand2', 'ИК-ГСН: rangeBand2 (канал 2), м'], ['opticalSeeker.rangeBand3', 'ИК-ГСН: rangeBand3 (канал 3), м'],
  ['opticalSeeker.rangeBand6', 'ИК-ГСН: rangeBand6 (канал 6), м'], ['opticalSeeker.rangeBand7', 'ИК-ГСН: rangeBand7 (канал 7), м'],
  ['opticalSeeker.rangeMax', 'ИК-ГСН: предельная дальность, м'], ['opticalSeeker.fov', 'ИК-ГСН: поле зрения, °'],
  ['opticalSeeker.angleMax', 'ИК-ГСН: макс. угол отклонения головки (обзор), °'], ['opticalSeeker.lockAngleMax', 'ИК-ГСН: макс. угол захвата, °'],
  ['opticalSeeker.rateMax', 'ИК-ГСН: макс. скорость слежения, °/с'], ['opticalSeeker.minAngleToSun', 'ИК-ГСН: мин. угол до Солнца, °'],
  ['opticalSeeker.gateWidth', 'ИК-ГСН: ширина строба (защита от ловушек)'], ['opticalSeeker.bandMaskToReject', 'ИК-ГСН: подавление ловушек (IRCCM), маска'],
  ['radarSeeker.band', 'РЛ ГСН: диапазон (band)'], ['radarSeeker.active', 'РЛ ГСН: активная', yes], ['radarSeeker.angleMax', 'РЛ ГСН: макс. угол отклонения, °'],
  ['radarSeeker.lockAngleMax', 'РЛ ГСН: макс. угол захвата, °'], ['radarSeeker.rateMax', 'РЛ ГСН: макс. скорость слежения, °/с'],
  ['radarSeeker.receiver.range', 'РЛ ГСН: дальность обнаружения (ЭПР ' + 'по receiver.rcs), м'], ['radarSeeker.receiver.rangeMax', 'РЛ ГСН: предельная дальность, м'],
  ['radarSeeker.receiver.rcs', 'РЛ ГСН: эталонная ЭПР цели, м²'], ['radarSeeker.sideLobesAttenuation', 'РЛ ГСН: подавление боковых лепестков, дБ'],
  ['guidanceAutopilot.aoaMax', 'Автопилот: макс. угол атаки, °'], ['guidanceAutopilot.reqAccelMax', 'Автопилот: макс. перегрузка манёвра, G'],
  ['guidanceAutopilot.propNavMult', 'Автопилот: коэффициент пропорциональной навигации'],
  ['hasProximityFuse', 'Неконтактный взрыватель', yes], ['proximityFuse.radius', 'Радиус срабатывания неконтактного взрывателя, м'],
  ['proximityFuse.armDistance', 'Взведение неконтактного взрывателя, м'], ['fuseDelayDist', 'Замедление взрывателя, м'], ['explodeTreshold', 'Чувствительность взрывателя, мм брони'],
  ['explosive.radius', 'Радиус фугасного действия, м'], ['cumulativeDamage.armorPower', 'Пробитие кумулятивной струёй, мм'],
];

function labelled(obj, root = '') {
  const flat = flatten(obj, root);
  const used = new Set();
  const lines = [];
  for (const [suffix, label, tf] of LABELS) {
    const hit = flat.find(([p]) => !used.has(p) && (p === suffix || p.endsWith('.' + suffix)) && !PID.test(p));
    if (!hit) continue;
    used.add(hit[0]);
    let v = hit[1];
    try { const parsed = JSON.parse(v); v = tf ? tf(parsed) : num(parsed); } catch { if (tf) v = tf(v); }
    lines.push(`${label}: ${v}`);
  }
  return { lines, used, flat };
}

function rest(flat, used, { pid = false } = {}) {
  return flat.filter(([p]) => !used.has(p) && !NOISE.test(p) && (pid || !PID.test(p))).map(([p, v]) => `${p} = ${v}`);
}

function clip(s) {
  return s.length > LIMIT ? s.slice(0, LIMIT) + '\n…(сокращено — уточните раздел)' : s;
}

// Бронепробитие по дистанциям: armorpower { ArmorPower0m: [мм, м], … }.
function penetration(b) {
  const ap = b.armorpower || b.armorPower;
  if (!ap || typeof ap !== 'object') return '';
  const rows = Object.values(ap).filter((x) => Array.isArray(x) && x.length >= 2).sort((a, c) => a[1] - c[1]);
  return rows.length ? 'Бронепробитие (по нормали), мм: ' + rows.map(([mm, m]) => `${m} м — ${num(mm, 0)}`).join('; ') : '';
}

// Таблицы дальности пуска по высотам (как в окне «зоны пуска» в игре).
function launchTables(g) {
  if (!g || typeof g !== 'object') return '';
  const out = [];
  for (const [k, t] of Object.entries(g)) {
    if (!/^table\d+$/.test(k) || !t || typeof t !== 'object') continue;
    out.push(`  высота ${t.altitude} м (скорость носителя М ${JSON.stringify(t.fighterMach)}, цели М ${JSON.stringify(t.targetMach)}): макс. дальность ${JSON.stringify(t.rangeMax)} м, мин. ${JSON.stringify(t.rangeMin)} м, в манёвренном бою макс. ${JSON.stringify(t.rangeMaxDogfight)} м, время полёта ${JSON.stringify(t.timeMax)} с`);
  }
  return out.length ? 'Таблицы дальности пуска (значения в массивах — по вариантам скорости носителя/ракурса цели, как в файлах игры):\n' + out.join('\n') : '';
}

function mainObject(json) {
  for (const k of ['rocket', 'bomb', 'torpedo', 'bullet']) {
    const v = json[k];
    if (v && typeof v === 'object') return { key: k, obj: Array.isArray(v) ? v[0] : v };
  }
  return { key: '', obj: json };
}

const KIND = { rocket: 'ракета / реактивный снаряд', bomb: 'бомба', torpedo: 'торпеда', bullet: 'снаряд' };

function formatWeapon(json, { id, name, version }) {
  const { key, obj } = mainObject(json);
  const { lines, used, flat } = labelled(obj);
  const table = launchTables(obj.guidance);
  for (const [p] of flat) if (/^guidance\.table\d+\./.test(p)) used.add(p);
  const pen = penetration(obj);
  const parts = [
    `${name} (id: ${id}) — ${KIND[key] || 'вооружение'}. Источник: файлы игры War Thunder (датамайн${version ? ', версия ' + version : ''}).`,
    'ГЛАВНОЕ:', ...lines.map((l) => '• ' + l), pen, table,
    'ВСЕ ОСТАЛЬНЫЕ ПАРАМЕТРЫ ИЗ ФАЙЛА ИГРЫ:', ...rest(flat, used),
    'Подсказка: значения взяты напрямую из файлов игры; в окне рентгена игра показывает их же (часть — пересчитанными с учётом навыков экипажа и модификаций).',
  ];
  return clip(parts.filter(Boolean).join('\n'));
}

// Все снаряды пушки: ленты/боеприпасы — объекты с полем bullet (объект или массив).
function shellsOf(gun) {
  const out = [];
  const seen = new Set();
  const add = (b) => {
    for (const x of Array.isArray(b) ? b : [b]) {
      if (!x || typeof x !== 'object') continue;
      const key = x.bulletName || JSON.stringify([x.mass, x.speed, x.bulletType]);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(x);
    }
  };
  if (gun.bullet) add(gun.bullet);
  for (const v of Object.values(gun)) if (v && typeof v === 'object' && !Array.isArray(v) && v.bullet) add(v.bullet);
  return out;
}

function shellBrief(b, names = {}) {
  const n = names[b.bulletName]?.ru || names[b.bulletName]?.en || b.bulletName || b.bulletType || '?';
  const r = b.rocket || {};
  // Кумулятивные: пробивает струя (cumulativeDamage), armorpower у них — лишь корпус снаряда.
  const cum = b.cumulativeDamage?.armorPower ?? r.cumulativeDamage?.armorPower;
  const pen = cum !== undefined ? `пробитие струёй ${cum} мм` : penetration(b).replace('Бронепробитие (по нормали), мм: ', 'пробитие ').split('; ').slice(0, 4).join('; ');
  const speed = b.speed ?? r.endSpeed ?? r.startSpeed;
  const ex = b.explosiveMass ? `, ВВ ${b.explosiveType} ${num(b.explosiveMass, 3)} кг` : r.explosiveMass ? `, ВВ ${r.explosiveType} ${num(r.explosiveMass, 3)} кг` : '';
  return `${n} (${b.bulletType || '?'}): ${num(b.mass ?? r.mass)} кг${speed !== undefined ? `, ${num(speed)} м/с` : ''}${ex}${pen ? ', ' + pen : ''}`;
}

function formatShell(b, { id, name, gun, version }) {
  const { lines, used, flat } = labelled(b);
  return clip([
    `${name} (id: ${id}) — снаряд${gun ? ' пушки ' + gun : ''}. Источник: файлы игры (датамайн${version ? ', версия ' + version : ''}).`,
    'ГЛАВНОЕ:', ...lines.map((l) => '• ' + l), penetration(b),
    'ВСЕ ОСТАЛЬНЫЕ ПАРАМЕТРЫ ИЗ ФАЙЛА ИГРЫ:', ...rest(flat, used),
  ].filter(Boolean).join('\n'));
}

function gunHead(gun) {
  const out = [];
  if (gun.shotFreq) out.push(`Темп/перезарядка по файлу: ${num(gun.shotFreq, 3)} выстр/с (≈ ${num(1 / gun.shotFreq, 2)} с между выстрелами, без навыков экипажа)`);
  if (gun.bullets > 0) out.push(`Боекомплект в пушке (bullets): ${gun.bullets}`);
  for (const k of ['maxDeltaAngle', 'maxDeltaAngleVertical', 'aimMinDist', 'aimMaxDist']) if (gun[k] !== undefined) out.push(`${k}: ${JSON.stringify(gun[k])}`);
  return out;
}

function formatGun(gun, { id, name, names = {}, version }) {
  const shells = shellsOf(gun);
  const own = Object.fromEntries(Object.entries(gun).filter(([, v]) => !(v && typeof v === 'object' && v.bullet)).filter(([k]) => k !== 'bullet'));
  return clip([
    `${name} (id: ${id}) — орудие. Источник: файлы игры (датамайн${version ? ', версия ' + version : ''}).`,
    ...gunHead(gun),
    `Снаряды (${shells.length}):`, ...shells.map((b) => '• ' + shellBrief(b, names)),
    'ПАРАМЕТРЫ ОРУДИЯ:', ...rest(flatten(own), new Set()),
    'Подробно по снаряду — wt_weapon с названием снаряда и этой техникой.',
  ].join('\n'));
}

// ---- рентген техники ----

const partName = (s) => String(s).replace(/_dm$/, '').replace(/_/g, ' ');

function armor(dp) {
  const out = [];
  for (const [group, parts] of Object.entries(dp || {})) {
    if (!parts || typeof parts !== 'object' || Array.isArray(parts)) continue;
    for (let [part, p] of Object.entries(parts)) {
      // У самолётов толщина задана названием группы материалов: armor10 — 10 мм брони.
      const air = /^armor(\d+)$/.exec(group);
      if (!p || typeof p !== 'object' || (p.armorThickness === undefined && !air)) continue;
      if (p.armorThickness === undefined) p = { ...p, armorThickness: +air[1] };
      const extra = [p.armorClass && `класс ${p.armorClass}`, p.armorQuality && `качество ${p.armorQuality}`, p.genericArmorQuality && `общее качество ${p.genericArmorQuality}`,
        p.variableThickness && 'переменная толщина', p.hp && `HP ${p.hp}`].filter(Boolean).join(', ');
      const nominal = p.armorThickness < 1 ? ' — условная толщина, состав см. «Комбинированная броня»' : '';
      out.push(`${partName(group)} / ${partName(part)}: ${p.armorThickness} мм${extra ? ' (' + extra + ')' : ''}${nominal}`);
    }
  }
  return out;
}

function modules(dp) {
  const out = [];
  for (const [group, parts] of Object.entries(dp || {})) {
    if (!parts || typeof parts !== 'object' || Array.isArray(parts)) continue;
    for (const [part, p] of Object.entries(parts)) {
      if (!p || typeof p !== 'object' || p.armorThickness !== undefined || p.hp === undefined || /^armor\d+$/.test(group)) continue;
      out.push(`${partName(group)} / ${partName(part)}: HP ${p.hp}${p.armorClass ? ', материал ' + p.armorClass : ''}`);
    }
  }
  return out;
}

function composite(x) {
  const out = [];
  for (const [k, a] of Object.entries(x || {})) {
    if (!a || typeof a !== 'object') continue;
    const layers = [].concat(a.armorArrayText?.layer || []).map((l) => `${partName(l.dmPart)}${l.xrayTextThickness !== undefined ? ' — ' + JSON.stringify(l.xrayTextThickness) + ' мм' : ''}`);
    out.push(`${partName(a.xrayDmPart || k)}${a.titleLoc ? ' (' + a.titleLoc + ')' : ''}: слои ${layers.join(' → ')}`);
  }
  return out;
}

function weaponsMount(cw) {
  const list = [].concat(cw?.Weapon || []);
  return list.map((w) => {
    const bits = [w.blk ? String(w.blk).split('/').pop() : w.preset || '?', w.trigger && `триггер ${w.trigger}`,
      w.limits && `углы: горизонт ${JSON.stringify(w.limits.yaw)}, вертикаль ${JSON.stringify(w.limits.pitch)}`,
      w.speedYaw !== undefined && `привод горизонт ${w.speedYaw}°/с`, w.speedPitch !== undefined && `вертикаль ${w.speedPitch}°/с`,
      w.autoLoader && 'автомат заряжания', w.bullets !== undefined && `боекомплект ${w.bullets}`,
      w.gunStabilizer && `стабилизатор: ${w.gunStabilizer.hasHorizontal ? 'горизонт' : ''}${w.gunStabilizer.hasVertical ? ' вертикаль' : ''} до ${w.gunStabilizer.horizontalSpeedLimitKPH || w.gunStabilizer.verticalSpeedLimitKPH || '?'} км/ч`,
      w.limitsTable && `ограничения углов по секторам ${JSON.stringify(w.limitsTable)}`];
    return bits.filter(Boolean).join(', ');
  });
}

function formatVehicle({ id, kind, data, guns = [], sensors = [], fm = null, ordnance = [], names = {}, version, section = 'all' }) {
  const want = (s) => section === 'all' || section === s;
  const nm = (x) => names[x]?.fru || names[x]?.ru || names[x]?.en || x;
  const out = [`РЕНТГЕН ${id} (${kind === 'tank' ? 'наземная техника' : kind === 'air' ? 'авиация' : 'флот'}) — из файлов игры (датамайн${version ? ', версия ' + version : ''}).`];
  if (want('mobility')) {
    out.push('', '== ПОДВИЖНОСТЬ ==');
    const vp = data.VehiclePhys;
    if (vp) {
      const e = vp.engine || {};
      out.push(`Масса: ${vp.Mass?.TakeOff ?? vp.Mass?.Empty ?? '?'} кг; двигатель: ${e.horsePowers ?? '?'} л.с., ${e.minRPM ?? '?'}–${e.maxRPM ?? '?'} об/мин, тип ${e.type || '?'}, ${[e.manufacturer, e.model].filter(Boolean).join(' ')}`);
      out.push(...rest(flatten({ engine: vp.engine, mechanics: vp.mechanics, Mass: vp.Mass }), new Set()));
    }
    for (const k of ['maxFwdSpeed', 'maxRevSpeed', 'maxAccel']) if (data[k] !== undefined) out.push(`${k}: ${data[k]}`);
    if (fm) {
      const m = fm.Mass || {};
      out.push(`Масса пустого: ${m.EmptyMass ?? '?'} кг, топливо: ${m.MaxFuelMass0 ?? '?'} кг, экипаж: ${fm.Crew ?? '?'}, длина: ${fm.Length ?? '?'} м`);
      const eng = Object.entries(fm).filter(([k]) => /^Engine\d+$|^EngineType\d+$/.test(k)).slice(0, 2);
      out.push(...rest(flatten(Object.fromEntries(eng)), new Set()).slice(0, 100));
    }
  }
  if (want('crew') && data.tank_crew) out.push('', '== ЭКИПАЖ ==', ...Object.entries(data.tank_crew).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => `${k}: роль ${v.role || '?'}, модуль ${partName(v.dmPart || '')}${v.substitute ? ', заменяет: ' + v.substitute : ''}`));
  if (want('armor')) {
    out.push('', '== БРОНЯ ==', ...armor(data.DamageParts));
    const c = composite(data.xray_viewer_data);
    if (c.length) out.push('Комбинированная броня (как в рентгене):', ...c);
  }
  if (want('modules')) out.push('', '== МОДУЛИ (прочность) ==', ...modules(data.DamageParts));
  if (want('weapons')) {
    out.push('', '== ВООРУЖЕНИЕ ==', ...weaponsMount(data.commonWeapons));
    for (const g of guns) out.push(`-- ${nm(g.id)} (${g.id}):`, ...gunHead(g.data), ...shellsOf(g.data).map((b) => '  • ' + shellBrief(b, names)));
    if (ordnance.length) out.push('Подвесное вооружение и ракеты: ' + [...new Set(ordnance)].map((x) => `${nm(x)} (${x})`).join(', '));
    out.push('Подробно по любому снаряду/ракете — wt_weapon с её названием и этой техникой.');
  }
  if (want('sensors') && sensors.length) {
    out.push('', '== ДАТЧИКИ И РЛС ==');
    for (const s of sensors) out.push(`-- ${s.id}:`, ...rest(flatten({ type: s.data.type, name: s.data.name, transivers: s.data.transivers, scopeRangeSets: s.data.scopeRangeSets }), new Set()).slice(0, 80));
  }
  return clip(out.join('\n'));
}

module.exports = { formatWeapon, formatShell, formatGun, formatVehicle, shellsOf, flatten, penetration, NOISE };
