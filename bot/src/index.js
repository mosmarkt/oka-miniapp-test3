import 'dotenv/config'
import { Telegraf, Markup } from 'telegraf'
import Database from 'better-sqlite3'

const BOT_TOKEN = process.env.BOT_TOKEN
const WEBAPP_URL = process.env.WEBAPP_URL // base url, we'll append ?hotel=
const MANAGERS_CHAT_ID = process.env.MANAGERS_CHAT_ID ? Number(process.env.MANAGERS_CHAT_ID) : null
const ASSIGN_MODE = (process.env.ASSIGN_MODE || 'manual').toLowerCase() // manual | roundrobin
const DEBUG = process.env.DEBUG === '1'
const SUPERVISOR_IDS = (process.env.SUPERVISOR_IDS || '').split(',').map(s => s.trim()).filter(Boolean).map(Number)

if (!BOT_TOKEN) { console.error('BOT_TOKEN is required'); process.exit(1) }
if (!WEBAPP_URL) { console.error('WEBAPP_URL is required'); process.exit(1) }
if (!MANAGERS_CHAT_ID) { console.error('MANAGERS_CHAT_ID is required'); process.exit(1) }

const bot = new Telegraf(BOT_TOKEN)
const log = (...a) => DEBUG && console.log('[DEBUG]', ...a)

const db = new Database('data.sqlite')
db.pragma('journal_mode = WAL')

db.exec(`
CREATE TABLE IF NOT EXISTS managers (
  user_id INTEGER PRIMARY KEY,
  name TEXT,
  username TEXT,
  is_active INTEGER DEFAULT 1,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS rr_state (
  id INTEGER PRIMARY KEY CHECK (id=1),
  last_user_id INTEGER
);
INSERT OR IGNORE INTO rr_state (id,last_user_id) VALUES (1, NULL);

CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  hotel_id TEXT,
  hotel_title TEXT,
  check_in TEXT,
  check_out TEXT,
  guests INTEGER,
  category TEXT,
  phone TEXT,
  client_user_id INTEGER,
  client_name TEXT,
  client_username TEXT,
  status TEXT DEFAULT 'NEW', -- NEW | ASSIGNED | CLOSED
  assigned_to INTEGER,      -- manager user_id
  assigned_at TEXT,
  source_json TEXT
);
`)

function webAppUrl(hotelId){
  const base = WEBAPP_URL.replace(/\/$/,'')
  const hasQuery = base.includes('?')
  if (hasQuery) return base // if you already put ?hotel= in env
  return `${base}/?hotel=${encodeURIComponent(hotelId)}`
}

function userDisplay(u){
  const name = [u?.first_name, u?.last_name].filter(Boolean).join(' ') || 'Менеджер'
  const username = u?.username ? '@'+u.username : null
  return username ? `${name} (${username})` : name
}

function clientLink(from){
  if (from?.username) return `https://t.me/${from.username}`
  return `tg://user?id=${from.id}`
}

function buildClientAutoReply(managerName){
  // "не ободряющий" — уверенный, спокойный, деловой
  return [
    'Спасибо! Мы получили вашу заявку ✅',
    '',
    'Сейчас уточняем наличие номеров на выбранные даты и актуальную стоимость, затем подготовим для вас оптимальное предложение.',
    '',
    `Ваш менеджер: ${managerName}.`,
    'Мы напишем вам в этом чате в ближайшее время.'
  ].join('\n')
}

function isSupervisor(userId){
  return SUPERVISOR_IDS.includes(userId)
}

function upsertManager(from){
  const name = [from?.first_name, from?.last_name].filter(Boolean).join(' ') || 'Менеджер'
  const username = from?.username || null
  db.prepare(`
    INSERT INTO managers (user_id, name, username, is_active)
    VALUES (@user_id, @name, @username, 1)
    ON CONFLICT(user_id) DO UPDATE SET name=excluded.name, username=excluded.username, is_active=1
  `).run({ user_id: from.id, name, username })
}

function getActiveManagers(){
  return db.prepare('SELECT user_id, name, username FROM managers WHERE is_active=1 ORDER BY user_id').all()
}

function pickRoundRobinManager(){
  const managers = getActiveManagers()
  if (!managers.length) return null

  const state = db.prepare('SELECT last_user_id FROM rr_state WHERE id=1').get()
  const last = state?.last_user_id

  let idx = 0
  if (last) {
    const i = managers.findIndex(m => m.user_id === last)
    idx = i >= 0 ? (i + 1) % managers.length : 0
  }
  const chosen = managers[idx]
  db.prepare('UPDATE rr_state SET last_user_id=? WHERE id=1').run(chosen.user_id)
  return chosen
}

async function postLeadToGroup(lead){
  const text =
`🆕 Заявка №${lead.id}
🏨 ${lead.hotel_title}

Заезд: ${lead.check_in}
Выезд: ${lead.check_out}
Гостей: ${lead.guests}
Категория: ${lead.category}
Телефон: ${lead.phone}

Клиент: ${lead.client_name}${lead.client_username ? ' (@'+lead.client_username+')' : ''}`

  const kb = []
  kb.push([ Markup.button.url('Открыть клиента', lead.client_username ? `https://t.me/${lead.client_username}` : `tg://user?id=${lead.client_user_id}`) ])

  if (lead.assigned_to) {
    kb.push([ Markup.button.callback('В работе ✅', `noop_${lead.id}`), Markup.button.callback('Закрыть ✅', `close_${lead.id}`) ])
  } else {
    kb.push([ Markup.button.callback('Забрать заявку', `take_${lead.id}`) ])
    kb.push([ Markup.button.callback('Закрыть ✅', `close_${lead.id}`) ])
  }

  return bot.telegram.sendMessage(MANAGERS_CHAT_ID, text, { reply_markup: { inline_keyboard: kb } })
}

async function assignLead(leadId, managerFrom){
  // atomic claim
  const stmt = db.prepare(`
    UPDATE leads
    SET status='ASSIGNED', assigned_to=@assigned_to, assigned_at=CURRENT_TIMESTAMP
    WHERE id=@id AND (assigned_to IS NULL)
  `)
  const res = stmt.run({ id: leadId, assigned_to: managerFrom.id })
  if (res.changes === 0) return { ok:false, reason:'already' }

  const lead = db.prepare('SELECT * FROM leads WHERE id=?').get(leadId)
  const managerName = userDisplay(managerFrom)

  // auto-reply to client
  try {
    await bot.telegram.sendMessage(lead.client_user_id, buildClientAutoReply(managerName))
  } catch (e) {
    // if client blocked bot, ignore
    log('client auto reply failed', e?.message)
  }

  return { ok:true, lead, managerName }
}

function leadStatusLine(lead){
  if (!lead.assigned_to) return 'Статус: 🟡 ожидает менеджера'
  const m = db.prepare('SELECT name, username FROM managers WHERE user_id=?').get(lead.assigned_to)
  const mName = m ? (m.username ? `${m.name} (@${m.username})` : m.name) : `ID ${lead.assigned_to}`
  return `Статус: 🟢 в работе • менеджер: ${mName}`
}

async function refreshMessage(ctx, leadId){
  // Try edit message with status line appended
  const lead = db.prepare('SELECT * FROM leads WHERE id=?').get(leadId)
  const base = (ctx.callbackQuery?.message?.text || '').replace(/\n\nСтатус:.*$/s, '')
  const updated = base + `\n\n${leadStatusLine(lead)}`
  try { await ctx.editMessageText(updated, { reply_markup: ctx.callbackQuery.message.reply_markup }) } catch {}
}

bot.start(async (ctx) => {
  const text = 'OKA Tours\nМини-приложения санаториев. Выберите объект:'
  return ctx.reply(text, Markup.inlineKeyboard([
    [Markup.button.webApp('Заполярье', webAppUrl('zapolyarye'))],
    [Markup.button.webApp('Сочи Парк Отель', webAppUrl('sochi-park'))],
    [Markup.button.webApp('АкваЛоо', webAppUrl('akvaloo'))],
  ]))
})

// Managers register themselves in the managers group
bot.command('iam', async (ctx) => {
  if (ctx.chat?.id !== MANAGERS_CHAT_ID) return ctx.reply('Команда доступна только в группе менеджеров.')
  upsertManager(ctx.from)
  return ctx.reply(`✅ Менеджер зарегистрирован: ${userDisplay(ctx.from)}`)
})

bot.command('help', async (ctx) => {
  return ctx.reply([
    'Команды:',
    '/start — меню санаториев',
    '/iam — зарегистрировать менеджера (использовать в группе менеджеров)',
    '/id — узнать chat_id текущего чата',
    '/leads — список заявок (только руководитель)'
  ].join('\n'))
})

bot.command('id', async (ctx) => ctx.reply(`chat_id: ${ctx.chat.id}`))

bot.command('leads', async (ctx) => {
  if (!isSupervisor(ctx.from.id)) return ctx.reply('Команда доступна только руководителю.')
  const rows = db.prepare('SELECT id, hotel_title, status, assigned_to, created_at FROM leads ORDER BY id DESC LIMIT 20').all()
  if (!rows.length) return ctx.reply('Заявок пока нет.')
  const lines = rows.map(r => `#${r.id} • ${r.hotel_title} • ${r.status}${r.assigned_to ? ' • менеджер '+r.assigned_to : ''}`)
  return ctx.reply('Последние заявки:\n' + lines.join('\n'))
})

bot.on('message', async (ctx) => {
  const msg = ctx.message
  const wad = msg?.web_app_data
  if (!wad?.data) return

  let payload
  try { payload = JSON.parse(wad.data) } catch { return ctx.reply('Не смог прочитать данные заявки.') }

  const from = ctx.from
  const lead = db.prepare(`
    INSERT INTO leads (hotel_id, hotel_title, check_in, check_out, guests, category, phone, client_user_id, client_name, client_username, source_json)
    VALUES (@hotel_id, @hotel_title, @check_in, @check_out, @guests, @category, @phone, @client_user_id, @client_name, @client_username, @source_json)
  `).run({
    hotel_id: payload.hotelId,
    hotel_title: payload.hotelTitle,
    check_in: payload.checkIn,
    check_out: payload.checkOut,
    guests: payload.guests,
    category: payload.category,
    phone: payload.phone,
    client_user_id: from.id,
    client_name: [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Клиент',
    client_username: from.username || null,
    source_json: wad.data
  })

  const leadId = lead.lastInsertRowid

  // Auto assign if roundrobin
  if (ASSIGN_MODE === 'roundrobin') {
    const chosen = pickRoundRobinManager()
    if (chosen) {
      // Create a fake managerFrom object
      const managerFrom = { id: chosen.user_id, first_name: chosen.name, username: chosen.username }
      // Directly set assignment in DB
      const res = db.prepare(`
        UPDATE leads SET status='ASSIGNED', assigned_to=@assigned_to, assigned_at=CURRENT_TIMESTAMP
        WHERE id=@id AND assigned_to IS NULL
      `).run({ id: leadId, assigned_to: chosen.user_id })
      if (res.changes) {
        // Auto reply to client
        try { await bot.telegram.sendMessage(from.id, buildClientAutoReply(chosen.username ? `${chosen.name} (@${chosen.username})` : chosen.name)) } catch {}
      }
    }
  }

  const stored = db.prepare('SELECT * FROM leads WHERE id=?').get(leadId)
  await postLeadToGroup(stored)

  // Client confirmation (neutral)
  await ctx.reply('✅ Заявка принята. Мы проверяем наличие и актуальную стоимость — скоро вернёмся с предложением.')
})

bot.action(/^take_(\d+)$/, async (ctx) => {
  const leadId = Number(ctx.match[1])
  // only managers group
  if (ctx.chat?.id !== MANAGERS_CHAT_ID) return ctx.answerCbQuery('Доступно только в группе менеджеров.')
  upsertManager(ctx.from)

  const result = await assignLead(leadId, ctx.from)
  if (!result.ok) return ctx.answerCbQuery('Заявка уже в работе у другого менеджера.')

  await ctx.answerCbQuery('✅ Заявка закреплена за вами')
  await refreshMessage(ctx, leadId)

  // Notify group
  try { await bot.telegram.sendMessage(MANAGERS_CHAT_ID, `✅ Заявка #${leadId} в работе у: ${userDisplay(ctx.from)}`) } catch {}
})

bot.action(/^close_(\d+)$/, async (ctx) => {
  const leadId = Number(ctx.match[1])
  if (ctx.chat?.id !== MANAGERS_CHAT_ID) return ctx.answerCbQuery('Доступно только в группе менеджеров.')
  // allow close by assigned manager or supervisor
  const lead = db.prepare('SELECT * FROM leads WHERE id=?').get(leadId)
  if (!lead) return ctx.answerCbQuery('Заявка не найдена.')
  if (lead.assigned_to && lead.assigned_to !== ctx.from.id && !isSupervisor(ctx.from.id)) {
    return ctx.answerCbQuery('Закрыть может назначенный менеджер или руководитель.')
  }
  db.prepare("UPDATE leads SET status='CLOSED' WHERE id=?").run(leadId)
  await ctx.answerCbQuery('✅ Закрыто')
  await refreshMessage(ctx, leadId)
})

bot.action(/^noop_(\d+)$/, async (ctx) => {
  const leadId = Number(ctx.match[1])
  const lead = db.prepare('SELECT * FROM leads WHERE id=?').get(leadId)
  await ctx.answerCbQuery(leadStatusLine(lead))
})

bot.launch().then(() => console.log('OKA Tours mini-CRM bot started'))
process.once('SIGINT', () => bot.stop('SIGINT'))
process.once('SIGTERM', () => bot.stop('SIGTERM'))
