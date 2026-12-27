// src/cockpit/MeScreen.tsx — the cockpit's own state (plans/0021 decision 14):
// how long the key stays unlocked and a way to lock it now, the Mayor he trusts
// (and any different key the backend has offered), the live connection and what
// the backend can do, notifications per kind of message, and the version.
import { useEffect, useRef, useState } from 'react';
import { Banner, Button, Card, Chip, Dot, Icon, SectionTitle, TimeAgo, useAlive } from '../ui';
import { Screen } from './Shell';
import { Row } from './MeRow';
import { IdeasOnlySection } from './IdeasOnlySection';
import { AccountsSection } from './AccountsSection';
import { liveLabel } from './liveLabel';
import { useUnlockedKey, useViewIndex } from './hooks';
import { recallRead, rememberRead } from './lastKnown';
import { MoveHomeButtons } from './MoveHome';
import { ArchivedCardsLink } from './ArchiveScreen';
import { HOMES, useStandby } from '../services/standby';
import { lock, sessionExpiresAt } from '../services/keySession';
import { isSupported as canSpeak, speak, useSpeechFailure } from '../services/speech';
import { useSpeaking } from './useSpeaking';
import { describeBuild } from '../services/buildLine';
import { RemindersSection } from './RemindersSection';
import { TalkSection } from './TalkSection';
import { WhatsNewOnGitHub } from './WhatsNew';
import { refreshNow, stopLive, useLive } from '../services/live';
import { fingerprint } from '../services/me';
import { useTrustMayorKey } from './useTrustMayorKey';
import { isPushSubscribed, pushSupported, rememberPushSubscribed, subscribeToPush } from '../services/push';
import { publicKeyHexFromMasterKey } from '../services/vault';
import { settingsRepo } from '../data/repositories';
import { DEFAULT_NOTIFICATION_SETTINGS, MESSAGE_CLASSES, type ClassNotificationSettings, type NotificationSettingsMap, type PushClass } from '../push/classOptions';
import { formatRoute } from '../nav/route';
import { toast } from '../ui/toastStore';
import { NOT_SAVED, sayWriteFailed } from '../ui/writeFailed';
import { noteAfterBroadcast } from '../services/noteAfterBroadcast';
import { APP_VERSION_STRING } from '../version';
import { getActiveAccount } from '../services/accounts';

const CLASS_LABELS: Record<PushClass, string> = {
  'decision-needed': 'Decisions',
  landing: 'Landings',
  alarm: 'Alarms',
  message: 'Messages',
  'move-home': 'Move home',
};

const SWITCHES: { key: keyof ClassNotificationSettings; label: string }[] = [
  { key: 'sound', label: 'Sound' },
  { key: 'vibrate', label: 'Vibrate' },
  { key: 'stayUntilDismissed', label: 'Stay until dismissed' },
  { key: 'quiet', label: 'Quiet' },
];

const SETTINGS_NAME = 'notificationSettings';

const LOCK_NOT_FORGOTTEN = 'Locked here, but this phone could not forget the key. Opening the app again today may not ask for your fingerprint.';

function Notifications() {
  const key = useUnlockedKey();
  // The switches as last read this session, so the screen is as tall as it was when it mounts again (scroll memory restores into it).
  const [settings, setSettingsNow] = useState<NotificationSettingsMap | null>(() => recallRead<NotificationSettingsMap>(SETTINGS_NAME).value ?? null);
  const setSettings = (next: NotificationSettingsMap) => {
    rememberRead(SETTINGS_NAME, next);
    setSettingsNow(next);
  };
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  // Where the last change the phone refused to keep is said: under the kind of message he tapped, or by Reset.
  const [notSaved, setNotSaved] = useState<{ at: PushClass | 'reset'; said: string } | null>(null);
  const changes = useRef(0);
  const alive = useAlive();

  useEffect(() => {
    // A read that lands after the screen is gone must set no state (mw-j0f2d.42).
    let gone = false;
    void settingsRepo.getNotificationSettings().then((loaded) => {
      if (!gone) setSettings(loaded);
    });
    void isPushSubscribed().then((on) => {
      if (!gone) setSubscribed(on);
    });
    return () => {
      gone = true;
    };
  }, []);

  async function enable() {
    if (!key) return;
    setBusy(true);
    try {
      const accountId = getActiveAccount().id;
      await subscribeToPush({ publicKeyHex: publicKeyHexFromMasterKey(key), unlockedKey: key });
      // The phone is subscribed now: a refused note of it must not tell him it failed.
      await noteAfterBroadcast(rememberPushSubscribed(accountId), 'that notifications are on');
      if (alive()) setSubscribed(true);
      toast('Notifications are on');
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (alive()) setBusy(false);
    }
  }

  /** Shows `next` at once; a refused write is said, and the switches go back to what is stored unless he has changed them since. */
  function keep(next: NotificationSettingsMap, write: () => Promise<void>, at: PushClass | 'reset', name: string) {
    const change = ++changes.current;
    const before = settings;
    setSettings(next);
    setNotSaved(null);
    void write().catch(async () => {
      sayWriteFailed(alive(), NOT_SAVED, (said) => setNotSaved({ at, said }), name);
      const stored = await settingsRepo.getNotificationSettings().catch(() => before);
      if (stored && alive() && change === changes.current) setSettings(stored);
    });
  }

  function toggle(messageClass: PushClass, switchKey: keyof ClassNotificationSettings, checked: boolean) {
    if (!settings) return;
    const next = { ...settings, [messageClass]: { ...settings[messageClass], [switchKey]: checked } };
    const label = SWITCHES.find((entry) => entry.key === switchKey)?.label;
    keep(next, () => settingsRepo.setNotificationSettings(next), messageClass, `${CLASS_LABELS[messageClass]}, ${label}`);
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Notifications">
      <SectionTitle>Notifications</SectionTitle>
      <Card className="divide-y divide-line">
        <Row label="On this phone">
          {!pushSupported() ? (
            <span className="text-faint">Not supported here</span>
          ) : subscribed ? (
            <Chip tone="done" icon="check">
              On
            </Chip>
          ) : (
            <Button size="sm" variant="primary" icon="bell" busy={busy} onClick={() => void enable()} disabled={!key}>
              Turn on
            </Button>
          )}
        </Row>
        {settings &&
          MESSAGE_CLASSES.map((messageClass) => (
            <div key={messageClass} className="flex flex-col gap-2 px-4 py-3" data-testid={`notification-row-${messageClass}`}>
              <span className="text-[14px] font-medium">{CLASS_LABELS[messageClass]}</span>
              <div className="flex flex-wrap gap-2">
                {SWITCHES.map(({ key: switchKey, label }) => (
                  <label key={switchKey} className="inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[13px]">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[var(--pc-accent)]"
                      checked={settings[messageClass][switchKey]}
                      onChange={(event) => toggle(messageClass, switchKey, event.target.checked)}
                    />
                    {label}
                  </label>
                ))}
              </div>
              {notSaved?.at === messageClass && (
                <p role="alert" className="text-[13px] text-danger">
                  {notSaved.said}
                </p>
              )}
            </div>
          ))}
        {settings && (
          <p className="px-4 py-3 text-[13px] text-muted">
            Vibrate without Sound still plays the phone's notification sound unless the phone is on vibrate; for vibrate only, set Postern's notification sound
            to None in the phone's settings.
          </p>
        )}
        {settings && (
          <div className="flex flex-col items-start gap-2 px-4 py-3">
            <Button size="sm" variant="ghost" onClick={() => keep(DEFAULT_NOTIFICATION_SETTINGS, () => settingsRepo.resetNotificationSettings(), 'reset', 'Reset to defaults')}>
              Reset to defaults
            </Button>
            {notSaved?.at === 'reset' && (
              <p role="alert" className="text-[13px] text-danger">
                {notSaved.said}
              </p>
            )}
          </div>
        )}
      </Card>
    </section>
  );
}

const TEST_VOICE_KEY = 'test-voice';
const TEST_VOICE_SENTENCE = "This is Postern testing your phone's voice.";

/** The voice, tried on its own: one fixed sentence by the same speak() a message uses, over whatever the phone is playing to now. */
function TestVoice() {
  const speaking = useSpeaking(TEST_VOICE_KEY);
  const failed = useSpeechFailure(TEST_VOICE_KEY);
  const [spoken, setSpoken] = useState(false);
  return (
    <section className="flex flex-col gap-2" aria-label="Voice">
      <SectionTitle>Voice</SectionTitle>
      <Card className="divide-y divide-line">
        <Row label="Reading aloud">
          {!canSpeak() ? (
            <span className="text-faint">Not supported here</span>
          ) : (
            <span className="flex flex-col items-end gap-1">
              <Button
                size="sm"
                icon="speaker"
                disabled={speaking}
                onClick={() => {
                  setSpoken(false);
                  speak(TEST_VOICE_SENTENCE, { key: TEST_VOICE_KEY, onEnd: () => setSpoken(true) });
                }}
              >
                Test voice
              </Button>
              {speaking && <span role="status">Speaking…</span>}
              {!speaking && failed !== null && (
                <span role="status" className="text-danger">
                  Voice failed: {failed}
                </span>
              )}
              {!speaking && failed === null && spoken && <span role="status">Spoken</span>}
            </span>
          )}
        </Row>
      </Card>
    </section>
  );
}

export function MeScreen() {
  const key = useUnlockedKey();
  const live = useLive();
  const mayorKey = useTrustMayorKey();
  const expires = sessionExpiresAt();
  const label = liveLabel(live);
  const build = describeBuild(APP_VERSION_STRING);
  const standby = useStandby();
  const viewState = useViewIndex();
  // In standby the view on the phone may be from a home that has since changed hands.
  const home = standby ? undefined : viewState?.index.view.host || undefined;
  // Said after a Lock the phone would not write; unlocking takes it away.
  const [lockSaid, setLockSaid] = useState<string | null>(null);
  if (key && lockSaid !== null) setLockSaid(null);
  const alive = useAlive();

  async function lockNow() {
    stopLive();
    if (!(await lock())) sayWriteFailed(alive(), LOCK_NOT_FORGOTTEN, setLockSaid);
  }

  return (
    <Screen title="Me" subtitle="Key, Mayor, connection, notifications">
      <div className="flex flex-col gap-6">
        <p aria-label="Build" className="flex flex-col gap-0.5">
          <span className="text-[14px] text-fg">{build.build}</span>
          {build.version && (
            <span className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] text-faint">
              <span>{build.version}</span>
              <WhatsNewOnGitHub className="underline underline-offset-2" />
            </span>
          )}
        </p>

        <section className="flex flex-col gap-2" aria-label="Key">
          <SectionTitle>Key</SectionTitle>
          <Card className="divide-y divide-line">
            <Row label="State">
              {key ? (
                <span className="inline-flex items-center gap-1.5">
                  <Dot tone="done" /> Unlocked
                </span>
              ) : (
                'Locked'
              )}
            </Row>
            {lockSaid && (
              <p role="alert" className="px-4 py-3 text-[13px] text-danger">
                {lockSaid}
              </p>
            )}
            {expires && <Row label="Stays unlocked until">{new Date(expires).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</Row>}
            {key && <Row label="Your key">{<span className="font-mono text-[12.5px]">{fingerprint(publicKeyHexFromMasterKey(key))}</span>}</Row>}
            <div className="flex flex-wrap gap-2 px-4 py-3">
              {key && (
                <Button size="sm" icon="lock" onClick={() => void lockNow()}>
                  Lock now
                </Button>
              )}
              <a href={formatRoute({ view: 'key' })} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-raised hover:text-fg">
                <Icon name="key" size={16} />
                Manage key and licence
              </a>
            </div>
          </Card>
        </section>

        <AccountsSection />

        <section className="flex flex-col gap-2" aria-label="The Mayor">
          <SectionTitle>The Mayor</SectionTitle>
          <Card className="divide-y divide-line">
            <Row label="Trusted key">
              {live.mayorKey ? <span className="font-mono text-[12.5px]">{fingerprint(live.mayorKey)}</span> : <span className="text-faint">Not known yet</span>}
            </Row>
            {live.offeredMayorKey && (
              <div className="px-4 py-3">
                <Banner
                  tone="needs"
                  icon="key"
                  action={
                    <Button size="sm" onClick={mayorKey.trust}>
                      Trust it
                    </Button>
                  }
                >
                  The backend now names {fingerprint(live.offeredMayorKey)}. Only trust it if you moved or re-keyed the Mayor.
                  {mayorKey.notSaved && (
                    <p role="alert" className="text-[13px] text-danger">
                      {mayorKey.notSaved}
                    </p>
                  )}
                </Banner>
              </div>
            )}
          </Card>
        </section>

        <ArchivedCardsLink />

        <section className="flex flex-col gap-2" aria-label="Prompts">
          <SectionTitle>Prompts</SectionTitle>
          <Card>
            <a href={formatRoute({ view: 'prompts' })} className="flex items-center gap-3 px-4 py-3 text-[14px] hover:bg-raised/60">
              <Icon name="sparkle" size={16} className="text-muted" />
              <span className="flex-1">Prompts</span>
              <span className="text-[13px] text-muted">Saved prompts: Run or Edit</span>
              <Icon name="forward" size={15} className="text-faint" />
            </a>
          </Card>
        </section>

        <section className="flex flex-col gap-2" aria-label="Home">
          <SectionTitle>Home</SectionTitle>
          <Card className="divide-y divide-line">
            <Row label="The factory's home">{home ?? <span className="text-faint">unknown</span>}</Row>
            <div className="px-4 py-3">
              <MoveHomeButtons hosts={HOMES} current={home} />
            </div>
          </Card>
        </section>

        <section className="flex flex-col gap-2" aria-label="Connection">
          <SectionTitle>Connection</SectionTitle>
          <Card className="divide-y divide-line">
            <Row label="Status">
              <span className="inline-flex items-center gap-1.5">
                <Dot tone={label.tone === 'neutral' ? 'neutral' : label.tone} />
                {label.text}
              </span>
            </Row>
            <Row label="Last heard">{live.lastHeard ? <TimeAgo at={live.lastHeard} /> : '—'}</Row>
            <Row label="Backend can">
              {live.me?.features.length ? (
                <span className="flex flex-wrap justify-end gap-1">
                  {live.me.features.map((feature) => (
                    <Chip key={feature}>{feature}</Chip>
                  ))}
                </span>
              ) : (
                <span className="text-faint">the old protocol only</span>
              )}
            </Row>
            {live.error && <p className="px-4 py-3 text-[13px] text-danger">{live.error}</p>}
            <div className="px-4 py-3">
              <Button size="sm" icon="refresh" onClick={() => void refreshNow({ force: true })} disabled={!key}>
                Refresh now
              </Button>
            </div>
          </Card>
        </section>

        <TalkSection />

        <Notifications />

        <RemindersSection />

        <IdeasOnlySection />

        <TestVoice />

        <section className="flex flex-col gap-2" aria-label="About">
          <SectionTitle>About</SectionTitle>
          <Card>
            <a href={formatRoute({ view: 'about' })} className="flex items-center gap-3 px-4 py-3 text-[14px] hover:bg-raised/60">
              <Icon name="quote" size={16} className="text-muted" />
              <span className="flex-1">About and credits</span>
              <span className="text-[13px] text-muted">What Postern is built on</span>
              <Icon name="forward" size={15} className="text-faint" />
            </a>
          </Card>
        </section>
      </div>
    </Screen>
  );
}
