import React, { useEffect, useMemo, useState } from 'react'

type TabKey = 'rooms'|'territory'|'beach'|'food'|'prices'|'book'
type Room = { name: string; bullets: string[]; image: string }
type PricesSource =
  | { mode: 'manual'; updatedAt?: string; items?: {label:string; value:string}[] }
  | { mode: 'remote'; remoteUrl: string; updatedAt?: string }

type HotelConfig = {
  id: string
  title: string
  subtitle: string
  partner: string
  heroImage: string
  accent: string
  tabs: { key: TabKey; label: string }[]
  rooms: Room[]
  content: {
    territory: { title: string; text: string }
    beach: { title: string; text: string }
    food: { title: string; text: string }
    prices: { title: string; disclaimer: string; source: PricesSource }
  }
  booking: { defaultRoomCategory: string; roomCategories: string[] }
}

declare global { interface Window { Telegram?: any } }

function getQueryParam(name: string): string | null {
  const url = new URL(window.location.href)
  return url.searchParams.get(name)
}

async function loadHotel(id: string): Promise<HotelConfig> {
  const res = await fetch(`/hotels/${id}.json`, { cache: 'no-store' })
  if (!res.ok) throw new Error('Hotel config not found')
  return res.json()
}

async function listHotels(): Promise<{id:string; title:string; subtitle:string; heroImage:string}[]>{
  const res = await fetch('/hotels/index.json', { cache:'no-store' })
  if (!res.ok) return []
  return res.json()
}

function clamp(n:number, min:number, max:number){ return Math.max(min, Math.min(max, n)) }

export default function App() {
  const hotelId = useMemo(() => getQueryParam('hotel'), [])
  const [hotel, setHotel] = useState<HotelConfig | null>(null)
  const [catalog, setCatalog] = useState<{id:string; title:string; subtitle:string; heroImage:string}[]>([])
  const [tab, setTab] = useState<TabKey>('rooms')

  // booking state
  const [checkIn, setCheckIn] = useState('')
  const [checkOut, setCheckOut] = useState('')
  const [guests, setGuests] = useState(2)
  const [category, setCategory] = useState('Стандарт')
  const [phone, setPhone] = useState('')

  useEffect(() => {
    const tg = window.Telegram?.WebApp
    if (tg) {
      tg.ready()
      tg.expand()
      try { tg.setHeaderColor?.('#0b0f17') } catch {}
      try { tg.setBackgroundColor?.('#0b0f17') } catch {}
    }
  }, [])

  useEffect(() => {
    if (!hotelId) {
      listHotels().then(setCatalog)
      return
    }
    loadHotel(hotelId).then((cfg) => {
      setHotel(cfg)
      setCategory(cfg.booking.defaultRoomCategory || cfg.booking.roomCategories[0] || 'Стандарт')
      document.documentElement.style.setProperty('--accent', cfg.accent)
    }).catch(() => {})
  }, [hotelId])

  const openHotel = (id:string) => {
    const url = new URL(window.location.href)
    url.searchParams.set('hotel', id)
    window.location.href = url.toString()
  }

  const goBook = () => setTab('book')
  const onPickRoom = (roomName: string) => { setCategory(roomName); setTab('book') }

  const validate = (): string | null => {
    if (!checkIn || !checkOut) return 'Выберите даты заезда и выезда'
    if (checkOut <= checkIn) return 'Дата выезда должна быть позже даты заезда'
    const digits = phone.replace(/\D/g, '')
    if (digits.length < 10) return 'Введите корректный телефон'
    return null
  }

  const sendToTelegram = () => {
    const tg = window.Telegram?.WebApp
    const err = validate()
    if (err) {
      tg?.showPopup?.({ title: 'Проверьте данные', message: err, buttons: [{ type: 'close' }] })
      return
    }

    const payload = {
      v: '1.0',
      brand: 'OKA Tours',
      hotelId: hotel?.id,
      hotelTitle: hotel?.title,
      checkIn, checkOut, guests, category, phone,
      ts: new Date().toISOString()
    }

    if (tg?.sendData) {
      tg.sendData(JSON.stringify(payload))
      tg.showPopup?.({
        title: 'Заявка отправлена',
        message: 'Менеджер OKA Tours уже получил заявку. Скоро свяжемся с подтверждением наличия и стоимости.',
        buttons: [{ type: 'close' }]
      })
      return
    }

    alert('Откройте Mini App внутри Telegram, чтобы отправить заявку.')
  }

  if (!hotelId) {
    return (
      <div className="container">
        <div className="brandTop"><span>OKA Tours</span></div>
        <div className="sectionTitle">Выберите объект</div>
        <div className="grid3">
          {catalog.map((h) => (
            <div key={h.id} className="roomCard" style={{ cursor:'pointer' }} onClick={() => openHotel(h.id)}>
              <img className="roomImg" src={h.heroImage} alt={h.title} />
              <div className="roomBody">
                <div className="roomName">{h.title}</div>
                <div className="small">{h.subtitle}</div>
                <button className="btn btnPrimary" onClick={(e) => { e.stopPropagation(); openHotel(h.id) }}>Открыть</button>
              </div>
            </div>
          ))}
        </div>
        <div style={{height:12}} />
        <div className="panel">
          <p className="text">Вы можете запускать один Mini App для 20–30 санаториев — переключение происходит через параметр <b>?hotel=</b>.</p>
        </div>
      </div>
    )
  }

  if (!hotel) {
    return (
      <div className="container">
        <div className="brandTop"><span>OKA Tours</span></div>
        <div className="card" style={{ padding: 18 }}>
          <div className="badge">Загрузка…</div>
        </div>
      </div>
    )
  }

  const pricesSource = hotel.content.prices.source
  const updated = (pricesSource as any).updatedAt ? `Обновлено: ${(pricesSource as any).updatedAt}` : ''

  return (
    <>
      <div className="container">
        <div className="brandTop"><span>OKA Tours</span></div>

        <div className="card hero">
          <img src={hotel.heroImage} alt={hotel.title} />
          <div className="heroOverlay" />
          <div className="heroInner">
            <h1 className="hTitle">{hotel.title}</h1>
            <p className="hSub">{hotel.subtitle}</p>
            <p className="hPartner">{hotel.partner}</p>
          </div>
        </div>

        <div className="tabsWrap">
          <div className="tabs">
            {hotel.tabs.map(t => (
              <button key={t.key} className={'tabBtn ' + (tab === t.key ? 'active' : '')} onClick={() => setTab(t.key)}>
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {tab === 'rooms' && (
          <>
            <div className="sectionTitle">Номера</div>
            <div className="grid3">
              {hotel.rooms.map((r) => (
                <div key={r.name} className="roomCard">
                  <img className="roomImg" src={r.image} alt={r.name} />
                  <div className="roomBody">
                    <div className="roomName">{r.name}</div>
                    <ul className="bullets">
                      {r.bullets.map((b) => <li key={b}>{b}</li>)}
                    </ul>
                    <button className="btn btnPrimary" onClick={() => onPickRoom(r.name)}>Выбрать</button>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ height: 12 }} />
            <div className="panel">
              <p className="text">Выберите категорию — и заполните даты, гостей и телефон. Менеджер OKA Tours продолжит общение в Telegram.</p>
            </div>
          </>
        )}

        {tab === 'territory' && (
          <>
            <div className="sectionTitle">{hotel.content.territory.title}</div>
            <div className="panel"><p className="text">{hotel.content.territory.text}</p></div>
          </>
        )}

        {tab === 'beach' && (
          <>
            <div className="sectionTitle">{hotel.content.beach.title}</div>
            <div className="panel"><p className="text">{hotel.content.beach.text}</p></div>
          </>
        )}

        {tab === 'food' && (
          <>
            <div className="sectionTitle">{hotel.content.food.title}</div>
            <div className="panel"><p className="text">{hotel.content.food.text}</p></div>
          </>
        )}

        {tab === 'prices' && (
          <>
            <div className="sectionTitle">{hotel.content.prices.title}</div>
            <div className="panel">
              <p className="text">{hotel.content.prices.disclaimer}</p>
              <hr className="sep" />

              {'mode' in pricesSource && pricesSource.mode === 'manual' && (
                <>
                  <div className="badge">Источник: вручную</div>
                  <div style={{ height: 10 }} />
                  {(pricesSource.items ?? []).map((it) => (
                    <div key={it.label} className="field" style={{ padding: '10px 12px' }}>
                      <label style={{ minWidth: 140 }}>{it.label}</label>
                      <div style={{ fontWeight: 900 }}>{it.value}</div>
                    </div>
                  ))}
                  {updated && <div className="small" style={{ marginTop: 10 }}>{updated}</div>}
                </>
              )}

              {'mode' in pricesSource && pricesSource.mode === 'remote' && (
                <>
                  <div className="badge">Источник: автообновление</div>
                  <div style={{ height: 10 }} />
                  <div className="small">Данные цен подтягиваются с сервера OKA Tours.</div>
                </>
              )}

              <div style={{ height: 12 }} />
              <button className="btn btnPrimary" onClick={goBook}>Перейти к бронированию</button>
            </div>
          </>
        )}

        {tab === 'book' && (
          <>
            <div className="sectionTitle">Забронировать</div>
            <div className="panel">
              <div className="form">
                <div className="field">
                  <label>Заезд</label>
                  <input type="date" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} />
                </div>
                <div className="field">
                  <label>Выезд</label>
                  <input type="date" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />
                </div>
                <div className="field">
                  <label>Гостей</label>
                  <div className="stepper">
                    <button onClick={() => setGuests(g => clamp(g - 1, 1, 10))}>−</button>
                    <span>{guests}</span>
                    <button onClick={() => setGuests(g => clamp(g + 1, 1, 10))}>+</button>
                  </div>
                </div>
                <div className="field">
                  <label>Номер</label>
                  <select value={category} onChange={(e) => setCategory(e.target.value)}>
                    {hotel.booking.roomCategories.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>Телефон</label>
                  <input inputMode="tel" placeholder="+7 ___ ___ __ __" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
                <button className="btn btnPrimary" onClick={sendToTelegram}>Отправить заявку</button>
                <div className="small">Менеджер свяжется с вами в Telegram после проверки наличия и стоимости.</div>
              </div>
            </div>
          </>
        )}
      </div>

      <div className="bottomBar">
        <div className="bottomInner">
          <button className="btn btnGhost" onClick={() => setTab('rooms')}>Разделы</button>
          <button className="btn btnPrimary" onClick={goBook}>Забронировать</button>
        </div>
      </div>
    </>
  )
}
