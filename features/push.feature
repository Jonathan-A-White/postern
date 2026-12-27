Feature: Classified push notifications

  Scenario: AC-1: decision-needed vibrates and stays until dismissed
    Given a pushed record of class "decision-needed"
    Then the notification vibrates and requires interaction to dismiss

  Scenario: AC-2: landing is a normal alert whose repeats replace each other
    Given a pushed record of class "landing"
    Then the notification is tagged "landing" so a repeat replaces it

  Scenario: AC-3: alarm is loud, insistent, and re-alerts on repeat
    Given a pushed record of class "alarm"
    Then the notification vibrates, requires interaction, and renotifies on repeat

  Scenario: AC-4: message is a quiet, watch-friendly buzz
    Given a pushed record of class "message"
    Then the notification is a soft buzz that does not require interaction

  Scenario: AC-5: subscribing posts the subscription
    Given notification permission will be granted
    When this phone subscribes to push
    Then the backend's VAPID key is fetched
    And the subscription is posted with this phone's public key

  Scenario: AC-6: a denied permission does not subscribe
    Given notification permission will be denied
    When this phone subscribes to push
    Then no subscription is posted

  Scenario: mw-f758y.22.2 AC1: subscribing with an unlocked key signs the challenge on every call
    Given notification permission will be granted and a key is unlocked
    When this phone subscribes to push
    Then both calls carried a signed proof of the unlocked key

  Scenario: mw-f758y.22.2 AC2: a 401 while subscribing shows "Licence required"
    Given notification permission will be granted and a key is unlocked
    And the backend answers every proved call with 401
    When this phone subscribes to push
    Then subscribing fails with "Licence required"

  Scenario: mw-gq6.251: a message's notification shows the title and first words the push carried
    Given a pushed message titled "Message in general" with the words "Closing six now..."
    Then the notification is titled "Message in general" and its body is "Closing six now..."
    And a pushed message with neither is titled "Message" with no body

  Scenario: mw-ft7ivqi: subscribing gives up when the app's worker is never ready
    Given notification permission will be granted and the app's worker is never ready
    When this phone subscribes to push and ten seconds pass
    Then subscribing fails with "The app is not ready to receive notifications yet. Try again in a moment."

  Scenario: mw-ezd6y6w AC-1: subscribing gives up when the phone's notification service never answers
    Given notification permission will be granted and the notification service is silent
    When this phone subscribes to push and thirty seconds pass
    Then subscribing fails with "Your phone’s notification service did not answer. Try again in a moment."
    And no subscription is posted

  Scenario: mw-ezd6y6w AC-2: a subscription that comes after the app gave up is taken down
    Given notification permission will be granted and the notification service is silent
    When this phone subscribes to push and thirty seconds pass
    And the notification service answers after all
    Then the late subscription is cancelled
