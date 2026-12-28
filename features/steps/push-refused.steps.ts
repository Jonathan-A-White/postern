// features/steps/push-refused.steps.ts — runs features/push-refused.feature (mw-uir710e): src/services/push.ts over the
// per-account registrations fake, with a browser that really holds the subscription it makes.
import { expect, vi } from 'vitest';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { isPushSubscribed, subscribeToPush } from '../../src/services/push';
import { challengeResponse, isChallengeRequest } from '../../tests/support/challenge-fetch';
import { installPushRegistrations } from '../../tests/support/push-registrations';

const feature = await loadFeature('features/push-refused.feature');

describeFeature(feature, ({ Scenario }) => {
  Scenario('mw-uir710e: a registration the backend refuses leaves notifications off', ({ Given, When, Then, And }) => {
    let said = '';

    Given('a phone that is not yet subscribed, and a backend that refuses to register it', () => {
      const { pushManager } = installPushRegistrations().registrations[0];
      const endpoint = 'https://push.example/refused';
      let held: object | null = null;
      const subscription = {
        endpoint,
        unsubscribe: async () => {
          held = null;
          return true;
        },
        toJSON: () => ({ endpoint, keys: { p256dh: 'p', auth: 'a' } }),
      };
      pushManager.getSubscription.mockImplementation(async () => held);
      pushManager.subscribe.mockImplementation(async () => (held = subscription));
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input);
          if (isChallengeRequest(url)) return challengeResponse();
          if (url.endsWith('/push/vapid-public-key')) return new Response(JSON.stringify({ publicKey: 'server-vapid-public-key' }), { status: 200 });
          return new Response('{}', { status: 500 });
        }),
      );
    });

    When('he turns notifications on', async () => {
      await subscribeToPush({ publicKeyHex: 'aa'.repeat(33) }).catch((err: Error) => {
        said = err.message;
      });
    });

    Then('he is told it could not register', () => {
      expect(said).toBe('Could not register for push (500).');
    });

    And('the app does not say notifications are on', async () => {
      expect(await isPushSubscribed('1')).toBe(false);
      vi.unstubAllGlobals();
    });
  });

  Scenario('mw-uir710e: a browser that never says whether it is subscribed still has notifications offered', ({ Given, When, Then }) => {
    let answered: boolean | undefined;

    Given('a browser that never answers whether it is subscribed', () => {
      installPushRegistrations().registrations[0].pushManager.getSubscription.mockImplementation(() => new Promise(() => undefined));
    });

    When('the app asks whether notifications are on', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      void isPushSubscribed('1').then((on) => {
        answered = on;
      });
    });

    Then('after 30 seconds the answer is no', async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      vi.useRealTimers();
      expect(answered).toBe(false);
    });
  });
});
