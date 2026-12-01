'use client'

import { useEffect, useState, type ReactNode } from 'react'

import { PlusIcon, Trash2Icon } from 'lucide-react'
import { DateLocalizer, momentLocalizer } from 'react-big-calendar'
import moment from 'moment'

import { EditDialogFooter, EditDialogHeader, FormError, SearchableSelect, type SearchableSelectOption } from '@/components/edit-dialog'
import { ListingCard } from '@/components/listing-card'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Calendar } from '@/components/ui/calendar'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import ShadcnBigCalendar from '@/components/shadcn-big-calendar/shadcn-big-calendar'
import type { MarketHourRow } from './types'
import type { ListingRow } from '@/app/admin/listings/components/types'
import { assetClassSchema, exceptionDateFormat, sessionRangeMessage, sessionSchema, sessionStateSchema, weekdayKeys, type Schedule } from '@/app/api/market-hours/input'

type Day = typeof weekdayKeys[number]
type SessionEntry = Schedule['sessions'][Day][number] & { id: string; day: Day }
type DatedEntry = { id: string; date: string }
type OptionRow = { id: string; name: string | null; code?: string; mic?: string; offset?: string }
type TargetSelectProps = {
  label: string
  resource: 'countries' | 'markets' | 'exchanges' | 'listings' | 'time-zones'
  value: string
  initialLabel: ReactNode
  onChange: (id: string) => void
}

function targetLabel(code?: string | null, name?: string | null, offset?: string | null) {
  const label = [code, name].filter(Boolean).join(' — ')
  return offset ? `${label} (${offset})` : label
}

function TargetSelect({ label, resource, value, initialLabel, onChange }: TargetSelectProps) {
  const [options, setOptions] = useState<SearchableSelectOption[]>([])
  const [selectedLabel, setSelectedLabel] = useState(initialLabel)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      setError('')
      const params = resource === 'listings'
        ? new URLSearchParams({ page: '1', pageSize: '100', id: search })
        : new URLSearchParams({ limit: '200', query: search })
      try {
        const response = await fetch(`/api/${resource}?${params}`, { signal: controller.signal })
        if (!response.ok) throw new Error(`Unable to load ${resource}.`)
        const { data } = await response.json()
        if (controller.signal.aborted) return
        setOptions(resource === 'listings'
          ? data.map((listing: ListingRow) => ({ value: listing.id, label: <ListingCard listing={listing} /> }))
          : data.map((row: OptionRow) => ({ value: row.id, label: targetLabel(row.code ?? row.mic, row.name, row.offset) || row.id })))
      } catch {
        if (!controller.signal.aborted) {
          setOptions([])
          setError(`Unable to load ${resource}.`)
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 200)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [resource, search])

  return (
    <div className='space-y-2'>
      <Label htmlFor={resource}>{label}{resource === 'time-zones' ? ' *' : ''}</Label>
      <SearchableSelect value={value} selectedLabel={selectedLabel || undefined} options={options} searchValue={search}
        onChange={id => {
          setSelectedLabel(options.find(option => option.value === id)?.label ?? '')
          onChange(id)
        }}
        onSearchChange={setSearch} loading={loading} emptyMessage={error || 'No results.'}
        placeholder={`Select ${label.toLowerCase()}`} buttonProps={{ id: resource }}
        buttonClassName={resource === 'listings' && value ? 'h-auto min-h-10 py-1.5' : undefined} />
    </div>
  )
}

const localizer: DateLocalizer = momentLocalizer(moment)
const templateWeekStart = moment([2023, 0, 8]) // A fixed Sunday for the recurring weekly calendar.

function SessionLabel({ event, title }: { event: { start: Date; end: Date }; title: string }) {
  if (localizer.startAndEndAreDateOnly(event.start, event.end)) {
    // A native button makes the all-day cell's click action accessible from the keyboard.
    return <button type='button' className='block w-full text-left'>{title}</button>
  }
  return <>{title}</>
}

function calendarTime(day: Day, clock: string) {
  const [hour, minute, second = 0] = clock.split(':').map(Number)
  return templateWeekStart.clone().add(weekdayKeys.indexOf(day), 'days').set({ hour, minute, second }).toDate()
}

function toDateMaybe(value: string) {
  return value ? moment(value, exceptionDateFormat, true).toDate() : undefined
}

function formatDateLabel(value: string) {
  return value ? moment(value, exceptionDateFormat, true).format('MMM D, YYYY') : 'Pick date'
}

type MarketHoursEditDialogProps = {
  row: MarketHourRow | null
  onClose: () => void
  onSave: (row: MarketHourRow) => void
}

export function MarketHoursEditDialog({ row, onClose, onSave }: MarketHoursEditDialogProps) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [formState, setFormState] = useState({
    countryId: row?.countryId ?? '', marketId: row?.storedMarketId ?? '', exchId: row?.exchId ?? '',
    listingId: row?.listingId ?? '', assetClass: row?.assetClass ?? '', timeZoneId: row?.timeZoneId ?? ''
  })
  const [sessionEvents, setSessionEvents] = useState<SessionEntry[]>(() => weekdayKeys.flatMap(day =>
    (row?.hours?.sessions[day] ?? []).map((entry, index) => ({ ...entry, day, id: `${day}-${index}` }))
  ))
  const [selectionError, setSelectionError] = useState<string | null>(null)
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null)
  const checkedSessions = sessionEvents.map(session => ({
    ...session, issue: sessionSchema.safeParse(session).error?.issues[0]
  }))
  const editingSession = checkedSessions.find(event => event.id === editingSessionId)
  const invalidSessions = checkedSessions.filter(session => session.issue)

  const [holidays, setHolidays] = useState<DatedEntry[]>(() =>
    (row?.hours?.holidays ?? []).map((date, index) => ({ date, id: String(index) }))
  )
  const [earlyCloses, setEarlyCloses] = useState(() =>
    Object.entries(row?.hours?.earlyCloses ?? {}).map(([date, time], index) => ({ date, time, id: String(index) }))
  )
  const [addHolidayOpen, setAddHolidayOpen] = useState(false)
  const [newHolidayDate, setNewHolidayDate] = useState<Date>()
  const [addEarlyCloseOpen, setAddEarlyCloseOpen] = useState(false)
  const [newEarlyCloseDate, setNewEarlyCloseDate] = useState<Date>()
  const [newEarlyCloseTime, setNewEarlyCloseTime] = useState('')

  function addSession(day: Day, start: string, end: string) {
    setSelectionError(null)
    const id = crypto.randomUUID()
    setSessionEvents(prev => [...prev, { id, day, start, end, state: 'market' }])
    setEditingSessionId(id)
  }

  function updateEditingSession(changes: Partial<SessionEntry>) {
    setSessionEvents(prev => prev.map(event => event.id === editingSessionId ? { ...event, ...changes } : event))
  }

  const calendarEvents = checkedSessions.filter(session => !session.issue).map(({ id, state, day, start, end }) => ({
    id, title: state, start: calendarTime(day, start), end: calendarTime(day, end)
  }))

  function handleSaveNewHoliday() {
    if (!newHolidayDate) return
    const date = moment(newHolidayDate).format(exceptionDateFormat)
    setHolidays(prev => [...prev, { id: crypto.randomUUID(), date }])
    setNewHolidayDate(undefined)
    setAddHolidayOpen(false)
  }

  function handleSaveNewEarlyClose() {
    if (!newEarlyCloseDate || !newEarlyCloseTime) return
    const date = moment(newEarlyCloseDate).format(exceptionDateFormat)
    setEarlyCloses(prev => [...prev, { id: crypto.randomUUID(), date, time: newEarlyCloseTime }])
    setNewEarlyCloseDate(undefined)
    setNewEarlyCloseTime('')
    setAddEarlyCloseOpen(false)
  }

  async function handleSave() {
    if (!formState.timeZoneId) {
      setError('Time zone is required.')
      return
    }
    const sessions: Schedule['sessions'] = { sunday: [], monday: [], tuesday: [], wednesday: [], thursday: [], friday: [], saturday: [] }
    for (const { day, start, end, state } of sessionEvents) sessions[day].push({ start, end, state })
    const closes = Object.fromEntries(earlyCloses.map(({ date, time }) => [date, time]))
    if (Object.keys(closes).length !== earlyCloses.length) {
      setError('Each early close needs its own date.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const response = await fetch(row ? `/api/market-hours/${encodeURIComponent(row.id)}` : '/api/market-hours', {
        method: row ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...Object.fromEntries(Object.entries(formState).map(([name, value]) => [name, value || null])),
          hours: { sessions, holidays: holidays.map(entry => entry.date), earlyCloses: closes }
        })
      })
      const payload = await response.json()
      if (!response.ok || !payload.data) throw new Error(payload.error || 'Failed to save market hours.')
      onSave(payload.data)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to save market hours.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Dialog open onOpenChange={open => { if (!open && !saving) onClose() }}>
        <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-[90vw]'>
          <EditDialogHeader
            title={row ? 'Edit Market Hours' : 'Add Market Hours'}
            description={row ? 'Update trading sessions, holidays, and early closes.' : 'Create a new market hours entry.'}
            showRequired={false}
          />
          <div className='flex flex-col gap-4'>
            <div className='grid gap-4 md:grid-cols-3'>
              <TargetSelect label='Country' resource='countries' value={formState.countryId}
                initialLabel={targetLabel(row?.countryCode, row?.countryName)}
                onChange={countryId => setFormState(prev => ({ ...prev, countryId }))} />
              <TargetSelect label='Market' resource='markets' value={formState.marketId}
                initialLabel={targetLabel(row?.marketCode, row?.marketName)}
                onChange={marketId => setFormState(prev => ({ ...prev, marketId }))} />
              <TargetSelect label='Exchange' resource='exchanges' value={formState.exchId}
                initialLabel={targetLabel(row?.exchangeMic, row?.exchangeName)}
                onChange={exchId => setFormState(prev => ({ ...prev, exchId }))} />
              <div className='space-y-2'>
                <Label htmlFor='asset-class'>Asset class</Label>
                <SearchableSelect value={formState.assetClass} placeholder='Select asset class' shouldFilter
                  buttonProps={{ id: 'asset-class' }}
                  options={assetClassSchema.options.map(value => ({ value, label: value }))}
                  onChange={assetClass => setFormState(prev => ({ ...prev, assetClass }))} />
              </div>
              <TargetSelect label='Listing' resource='listings' value={formState.listingId}
                initialLabel={row?.listingBase && row.listingAssetClass ? <ListingCard listing={{
                  base: row.listingBase, quote: row.listingQuote, name: row.listingName, iconUrl: row.listingIconUrl,
                  assetClass: row.listingAssetClass, primaryMicCode: row.listingPrimaryMicCode
                }} /> : 'Listing unavailable'}
                onChange={listingId => setFormState(prev => ({ ...prev, listingId }))} />
              <TargetSelect label='Time zone' resource='time-zones' value={formState.timeZoneId}
                initialLabel={targetLabel(null, row?.timeZoneName, row?.timeZoneOffset)}
                onChange={timeZoneId => setFormState(prev => ({ ...prev, timeZoneId }))} />
            </div>

            <div className='flex flex-col gap-4'>
              <div className='flex flex-col overflow-hidden rounded-lg border bg-card'>
                <div className='flex items-center justify-between border-b px-4 py-2'>
                  <div>
                    <p className='text-sm font-medium'>Sessions</p>
                    <p className='text-xs text-muted-foreground'>Select a time range to add a session, or select a session to edit it.</p>
                  </div>
                  <Button size='sm' variant='secondary' onClick={() => addSession('sunday', '09:00:00', '16:00:00')}>
                    <PlusIcon className='h-4 w-4' />
                    Add Session
                  </Button>
                </div>
                <FormError message={selectionError} />
                {invalidSessions.map(session => (
                  <Button type='button' variant='outline' key={session.id} onClick={() => setEditingSessionId(session.id)}>
                    Fix {session.day} session ({session.start}–{session.end})
                  </Button>
                ))}
                <div className='h-[420px] overflow-hidden'>
                  <ShadcnBigCalendar
                    localizer={localizer}
                    events={calendarEvents}
                    components={{ event: SessionLabel }}
                    titleAccessor='title'
                    toolbar={false}
                    showMultiDayTimes
                    culture='en'
                    eventPropGetter={event => ({ className: event.title === 'market' ? 'primary' : 'secondary' })}
                    defaultView='week'
                    views={['week']}
                    formats={{ dayFormat: 'dddd' }}
                    step={30}
                    timeslots={2}
                    min={templateWeekStart.clone().startOf('day').toDate()}
                    max={templateWeekStart.clone().startOf('day').hour(23).minute(59).second(59).toDate()}
                    defaultDate={templateWeekStart.toDate()}
                    style={{ height: '100%' }}
                    selectable
                    onSelectSlot={({ start, end }) => {
                      const nextMidnight = localizer.add(localizer.startOf(start, 'day'), 1, 'day')
                      if (end <= start || end > nextMidnight) {
                        setSelectionError(sessionRangeMessage)
                        return
                      }
                      addSession(weekdayKeys[start.getDay()], moment(start).format('HH:mm:ss'),
                        end.getTime() === nextMidnight.getTime() ? '24:00:00' : moment(end).format('HH:mm:ss'))
                    }}
                    onSelectEvent={event => setEditingSessionId(event.id)}
                    onKeyPressEvent={(session, event) => {
                      if ('key' in event && (event.key === 'Enter' || event.key === ' ')) {
                        event.preventDefault()
                        setEditingSessionId(session.id)
                      }
                    }}
                  />
                </div>
              </div>
            </div>

            <div className='grid gap-4 md:grid-cols-2'>
              <div className='rounded-lg border bg-card p-3'>
                <div className='flex items-center justify-between mb-2'>
                  <p className='text-sm font-medium'>Holidays</p>
                  <Popover open={addHolidayOpen} onOpenChange={open => {
                    setAddHolidayOpen(open)
                    if (!open) setNewHolidayDate(undefined)
                  }}>
                    <PopoverTrigger asChild>
                      <Button size='icon' variant='secondary' aria-label='Add holiday'>
                        <PlusIcon className='h-4 w-4' />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className='p-3 space-y-3' align='end'>
                      <div className='text-sm font-medium'>Add holiday</div>
                      <Calendar
                        mode='single'
                        selected={newHolidayDate}
                        defaultMonth={newHolidayDate}
                        onSelect={setNewHolidayDate}
                        autoFocus
                      />
                      <div className='flex justify-end gap-2'>
                        <Button variant='outline' size='sm' onClick={() => { setAddHolidayOpen(false); setNewHolidayDate(undefined) }}>
                          Cancel
                        </Button>
                        <Button size='sm' disabled={!newHolidayDate} onClick={handleSaveNewHoliday}>
                          Save
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>
                <div className='space-y-2 max-h-52 overflow-auto pr-1'>
                  {holidays.map(h => (
                    <div key={h.id} className='flex items-center gap-2'>
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button
                            variant='outline'
                            className='w-full justify-start text-left font-normal'
                          >
                            {formatDateLabel(h.date)}
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className='p-0' align='start'>
                          <Calendar
                            mode='single'
                            required
                            selected={toDateMaybe(h.date)}
                            defaultMonth={toDateMaybe(h.date)}
                            onSelect={date => {
                              const value = moment(date).format(exceptionDateFormat)
                              setHolidays(prev => prev.map(x => (x.id === h.id ? { ...x, date: value } : x)))
                            }}
                            autoFocus
                          />
                        </PopoverContent>
                      </Popover>
                      <Button size='icon' variant='ghost' aria-label='Remove holiday' onClick={() => setHolidays(prev => prev.filter(x => x.id !== h.id))}>
                        <Trash2Icon className='h-4 w-4' />
                      </Button>
                    </div>
                  ))}
                  {!holidays.length && <p className='text-xs text-muted-foreground'>No holidays.</p>}
                </div>
              </div>
              <div className='rounded-lg border bg-card p-3'>
                <div className='flex items-center justify-between mb-2'>
                  <p className='text-sm font-medium'>Early closes</p>
                  <Popover open={addEarlyCloseOpen} onOpenChange={open => {
                    setAddEarlyCloseOpen(open)
                    if (!open) {
                      setNewEarlyCloseDate(undefined)
                      setNewEarlyCloseTime('')
                    }
                  }}>
                    <PopoverTrigger asChild>
                      <Button size='icon' variant='secondary' aria-label='Add early close'>
                        <PlusIcon className='h-4 w-4' />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className='p-3 space-y-3' align='end'>
                      <div className='text-sm font-medium'>Add early close</div>
                      <Calendar
                        mode='single'
                        selected={newEarlyCloseDate}
                        defaultMonth={newEarlyCloseDate}
                        onSelect={setNewEarlyCloseDate}
                        autoFocus
                      />
                      <div className='space-y-1'>
                        <Label htmlFor='early-close-time' className='text-xs'>Time (HH:MM)</Label>
                        <Input
                          type='text'
                          placeholder='HH:MM'
                          id='early-close-time'
                          value={newEarlyCloseTime}
                          onChange={e => setNewEarlyCloseTime(e.target.value)}
                        />
                      </div>
                      <div className='flex justify-end gap-2'>
                        <Button variant='outline' size='sm' onClick={() => {
                          setAddEarlyCloseOpen(false)
                          setNewEarlyCloseDate(undefined)
                          setNewEarlyCloseTime('')
                        }}>
                          Cancel
                        </Button>
                        <Button size='sm' disabled={!newEarlyCloseDate || !newEarlyCloseTime} onClick={handleSaveNewEarlyClose}>
                          Save
                        </Button>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>
                <div className='space-y-2 max-h-52 overflow-auto pr-1'>
                  {earlyCloses.map(ec => (
                    <div key={ec.id} className='grid grid-cols-10 items-center gap-2'>
                      <div className='col-span-6'>
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button
                              variant='outline'
                              className='w-full justify-start text-left font-normal'
                            >
                              {formatDateLabel(ec.date)}
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent className='p-0' align='start'>
                            <Calendar
                              mode='single'
                              required
                              selected={toDateMaybe(ec.date)}
                              defaultMonth={toDateMaybe(ec.date)}
                              onSelect={date => {
                                const value = moment(date).format(exceptionDateFormat)
                                setEarlyCloses(prev => prev.map(x => (x.id === ec.id ? { ...x, date: value } : x)))
                              }}
                              autoFocus
                            />
                          </PopoverContent>
                        </Popover>
                      </div>
                      <Input
                        type='text'
                        placeholder='HH:MM'
                        className='col-span-3'
                        aria-label='Early closing time'
                        value={ec.time}
                        onChange={e => {
                          const value = e.target.value
                          setEarlyCloses(prev => prev.map(x => (x.id === ec.id ? { ...x, time: value } : x)))
                        }}
                      />
                      <Button size='icon' variant='ghost' aria-label='Remove early close' onClick={() => setEarlyCloses(prev => prev.filter(x => x.id !== ec.id))}>
                        <Trash2Icon className='h-4 w-4' />
                      </Button>
                    </div>
                  ))}
                  {!earlyCloses.length && <p className='text-xs text-muted-foreground'>No early closes.</p>}
                </div>
              </div>
            </div>
          </div>
          <EditDialogFooter
            onCancel={onClose}
            onSubmit={handleSave}
            submitType='button'
            submitLabel={row ? 'Save changes' : 'Create market hours'}
            submitDisabled={invalidSessions.length > 0}
            loading={saving}
            leftSlot={<FormError message={error} className='mr-auto' />}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={!!editingSession} onOpenChange={open => { if (!open) setEditingSessionId(null) }}>
        <DialogContent className='max-w-md'>
          <DialogHeader>
            <DialogTitle>Edit session</DialogTitle>
            <DialogDescription>Adjust the selected session.</DialogDescription>
          </DialogHeader>
          {editingSession ? (
            <div className='space-y-3'>
              <div className='space-y-1'>
                <Label htmlFor='session-day'>Weekday</Label>
                <SearchableSelect value={editingSession.day} placeholder='Select weekday' showClear={false}
                  buttonProps={{ id: 'session-day' }} options={weekdayKeys.map(value => ({ value, label: value }))}
                  onChange={day => updateEditingSession({ day: day as Day })} />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='session-state'>State</Label>
                <SearchableSelect value={editingSession.state} placeholder='Select state' showClear={false}
                  buttonProps={{ id: 'session-state' }} options={sessionStateSchema.options.map(value => ({ value, label: value }))}
                  onChange={state => updateEditingSession({ state: state as SessionEntry['state'] })} />
              </div>
              <div className='grid grid-cols-2 gap-2'>
                <div className='space-y-1'>
                  <Label htmlFor='session-start' className='text-xs'>Start</Label>
                  <Input
                    type='text'
                    placeholder='HH:MM'
                    id='session-start'
                    value={editingSession.start}
                    aria-invalid={editingSession.issue?.path[0] === 'start'}
                    onChange={e => updateEditingSession({ start: e.target.value })}
                  />
                </div>
                <div className='space-y-1'>
                  <Label htmlFor='session-end' className='text-xs'>End</Label>
                  <Input
                    type='text'
                    placeholder='HH:MM'
                    id='session-end'
                    value={editingSession.end}
                    aria-invalid={editingSession.issue?.path[0] === 'end'}
                    onChange={e => updateEditingSession({ end: e.target.value })}
                  />
                </div>
              </div>
              <FormError message={editingSession.issue?.message} />
              <div className='flex justify-between'>
                <Button variant='destructive' type='button' onClick={() => {
                  setSessionEvents(prev => prev.filter(event => event.id !== editingSession.id))
                  setEditingSessionId(null)
                }}>
                  Delete session
                </Button>
                <Button type='button' disabled={!!editingSession.issue} onClick={() => setEditingSessionId(null)}>
                  Done
                </Button>
              </div>
            </div>
          ) : (
            <p className='text-sm text-muted-foreground'>Select a session from the calendar to edit.</p>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
