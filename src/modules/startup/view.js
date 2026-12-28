// Интерфейс менеджера автозагрузки: список, влияние, переключение, журнал с откатом.
import { h, call, toast, toggle, icon, fmtBytes } from '../../renderer/util.js';

const SOURCE = {
  registry: (it) => `Реестр · ${it.scope === 'user' ? 'пользователь' : 'все пользователи'}`,
  folder: (it) => `Папка «Автозагрузка» · ${it.scope === 'user' ? 'пользователь' : 'все'}`,
  task: () => 'Планировщик задач',
  runonce: (it) => `RunOnce · запустится один раз при следующем входе (${it.scope === 'user' ? 'пользователь' : 'все'})`,
  policy: (it) => `Политика Windows · ${it.scope === 'user' ? 'пользователь' : 'все'}`,
  stale: () => 'След удалённой записи',
};

// Кто запустил программу при входе — понятными словами.
function parentLabel(p) {
  const n = (p.parent || '').toLowerCase();
  if (n === 'explorer.exe') return 'автозагрузка (реестр Run / папка / RunOnce)';
  if (n === 'svchost.exe') return 'служба Windows или Планировщик задач';
  if (n === 'sihost.exe') return 'автозапуск приложения из Microsoft Store';
  if (!n) return 'процесс уже завершился (обычно Планировщик или установщик)';
  return 'запущено программой ' + p.parent;
}

async function reportCard() {
  const r = await call('startup', 'logonReport');
  const body = h('div');
  const fill = (rep) => {
    if (!rep) return body.replaceChildren(h('div.sub', 'Отчёт снимется сам через пару минут после следующего входа в Windows (если DeskPilot стоит в автозапуске) или нажмите «Снять сейчас».'));
    const own = rep.processes.filter((p) => p.parent && p.parent.toLowerCase() !== p.name.toLowerCase());
    body.replaceChildren(
      h('div.sub', `Вход: ${new Date(rep.logon).toLocaleString('ru-RU')} · снято: ${new Date(rep.collected).toLocaleString('ru-RU')}`),
      rep.restartApps ? h('div', { style: { color: 'var(--warn)', marginTop: '6px' } }, 'Включено «Автоматически перезапускать приложения после входа» (Параметры → Учётные записи → Варианты входа) — Windows сам открывает программы, которые были открыты при выключении.') : '',
      rep.persistFolders ? h('div', { style: { color: 'var(--warn)', marginTop: '6px' } }, 'Включено «Восстанавливать окна папок при входе» (Проводник → Параметры → Вид) — папки, открытые при выключении, открываются снова.') : '',
      rep.folders.length ? h('div', { style: { marginTop: '6px' } }, h('b', 'Окна папок после входа: '), rep.folders.join(', ')) : '',
      h('div.list', { style: { marginTop: '8px' } }, own.map((p) => h('div.list-item',
        h('div.sub', { style: { minWidth: '60px' } }, new Date(p.started).toLocaleTimeString('ru-RU')),
        h('div.grow', h('div', p.name), h('div.sub.ellipsis', { title: p.command }, parentLabel(p) + ' · ' + p.path))))));
  };
  fill(r);
  return h('div.card', { style: { marginTop: '16px' } },
    h('div.row.between', h('h2', { style: { margin: 0 } }, 'Что запустилось при входе'),
      h('button.btn.small', { onclick: async () => { toast('Снимаю отчёт…'); fill(await call('startup', 'collectLogon')); } }, 'Снять сейчас')),
    h('div.sub', { style: { margin: '6px 0' } }, 'Ловит то, чего не видно ни здесь, ни в Диспетчере задач: кто на самом деле запустил программу или открыл папку.'),
    body);
}
let root = null;
let items = [];
let filter = 'all';
let busy = false;

async function onToggle(it, enabled, sw) {
  if (busy) return;
  const verb = enabled ? 'Включить' : 'Отключить';
  const admin = it.hive === 'HKLM' || it.source === 'task' ? '\n\nДля этой записи могут понадобиться права администратора (появится окно UAC).' : '';
  if (!confirm(`${verb} автозапуск «${it.name}»?\n\nПеред изменением будет сохранена резервная копия, отменить можно в журнале ниже.${admin}`)) {
    sw.querySelector('input').checked = !enabled;
    return;
  }
  busy = true;
  try {
    await call('startup', 'setEnabled', it, enabled);
    toast(`${it.name}: ${enabled ? 'включено' : 'отключено'}`);
  } catch {
    sw.querySelector('input').checked = !enabled;
  } finally {
    busy = false;
  }
  load();
}

function table() {
  const list = filter === 'all' ? items : items.filter((i) => i.source === filter);
  if (!list.length) return h('div.empty', 'Записей нет');
  return h('table.table',
    h('thead', h('tr', h('th', 'Вкл.'), h('th', 'Программа'), h('th', 'Источник'), h('th', 'Влияние'), h('th', ''))),
    h('tbody', list.map((it) => {
      let sw;
      sw = it.readonly ? h('span.sub', { title: 'Эту запись нельзя переключить — только просмотр' }, it.source === 'stale' ? (it.enabled ? 'вкл' : 'выкл') : '—')
        : toggle(it.enabled, (v) => onToggle(it, v, sw));
      return h('tr', { style: { opacity: it.enabled ? 1 : 0.6 } },
        h('td', sw),
        h('td', { style: { maxWidth: '420px' } },
          h('div', { style: { fontWeight: 600, wordBreak: 'break-all' } }, it.name),
          h('div.sub.ellipsis', { title: it.command }, it.source === 'stale' ? 'Запись удалена — Windows помнит только отметку вкл/выкл' : (it.command || '—')),
          /\\(Temp|tmp)\\/i.test(it.command || '') ? h('div', { style: { color: 'var(--warn)', fontSize: '12px' } }, 'Запускается из временной папки — после очистки Temp перестанет работать') : ''),
        h('td.sub', SOURCE[it.source](it)),
        h('td', h('span.badge.' + it.impact.level, { title: it.impact.exists ? `Размер файла: ${fmtBytes(it.impact.size)}` : 'Файл не найден' }, it.impact.label),
          !it.impact.exists && h('div.sub', { style: { fontSize: '11px' } }, 'файл не найден')),
        h('td', h('button.icon-btn', { title: 'Показать файл в проводнике', onclick: () => call('startup', 'reveal', it) }, icon('folder'))));
    })));
}

async function journalCard() {
  const journal = await call('startup', 'journal');
  return h('div.card', { style: { marginTop: '16px' } },
    h('div.row.between', h('h2', { style: { margin: 0 } }, 'Журнал изменений'),
      h('button.btn.small', { onclick: () => call('startup', 'openBackups') }, 'Папка резервных копий')),
    journal.length ? h('div.list', { style: { marginTop: '8px' } }, journal.slice(0, 30).map((e) => h('div.list-item',
      h('div.grow',
        h('div', `${e.action === 'disable' ? 'Отключено' : 'Включено'}: ${e.item.name}`),
        h('div.sub', `${new Date(e.ts).toLocaleString('ru-RU')} · копий: ${e.backups.length}${e.undone ? ' · отменено' : ''}`)),
      !e.undone && h('button.btn.small', {
        onclick: async () => {
          if (!confirm(`Вернуть прежнее состояние «${e.item.name}»?`)) return;
          await call('startup', 'undo', e.id);
          toast('Изменение отменено');
          load();
        },
      }, icon('undo'), ' Отменить')))) : h('div.sub', { style: { marginTop: '8px' } }, 'Изменений пока не было'));
}

async function load() {
  const body = root.querySelector('#body');
  body.replaceChildren(h('div.empty', 'Читаю автозагрузку…'));
  try {
    items = await call('startup', 'list');
  } catch {
    body.replaceChildren(h('div.empty', 'Не удалось прочитать список автозагрузки'));
    return;
  }
  const enabled = items.filter((i) => i.enabled);
  const heavy = enabled.filter((i) => i.impact.level === 'high');
  const tabs = h('div.tabs', [['all', 'Все'], ['registry', 'Реестр'], ['folder', 'Папка'], ['task', 'Планировщик'], ['runonce', 'RunOnce'], ['policy', 'Политики'], ['stale', 'Следы']]
    .filter(([id]) => id === 'all' || ['registry', 'folder', 'task'].includes(id) || items.some((i) => i.source === id)).map(([id, label]) =>
    h('button', { className: filter === id ? 'active' : '', onclick: () => { filter = id; load(); } },
      `${label} (${id === 'all' ? items.length : items.filter((i) => i.source === id).length})`)));
  body.replaceChildren(
    h('div.grid.cols-3', { style: { marginBottom: '16px' } },
      h('div.card', h('div.sub', 'Всего записей'), h('div.stat', String(items.length))),
      h('div.card', h('div.sub', 'Включено'), h('div.stat', String(enabled.length))),
      h('div.card', h('div.sub', 'Сильно влияют (включены)'), h('div.stat', { style: { color: heavy.length ? 'var(--danger)' : '' } }, String(heavy.length)))),
    h('div.card', h('div.row.between', { style: { marginBottom: '8px', flexWrap: 'wrap' } }, tabs,
      h('span.sub', 'Отключение обратимо: запись не удаляется, а помечается как в Диспетчере задач')), table()),
    await reportCard(),
    await journalCard());
}

export default {
  async mount(el) {
    root = el;
    root.append(
      h('div.page-head', h('h1', 'Автозагрузка'), h('button.btn', { onclick: () => load() }, 'Обновить')),
      h('div', { id: 'body' }));
    await load();
  },
};
