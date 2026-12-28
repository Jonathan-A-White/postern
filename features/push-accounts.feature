Feature: Pushes per account

  Scenario: mw-9rp4hu.23 AC1: a push is shown from the database of the account it is for, whichever account is open
    Given two accounts that keep different notification switches for a message
    When a message is pushed to the second account's registration, then to the first's
    Then the second account's notification is silent and the first account's sounds
    And a tap on the second account's notification told the window to switch to the second account

  Scenario: mw-9rp4hu.23 AC1: with one account a push behaves as it did
    Given one account that keeps the default notification switches
    When a message is pushed to the app's own registration
    Then the notification sounds and nothing in it names an account other than the first

  Scenario: mw-9rp4hu.23 AC2: each account subscribes with its own backend
    Given a second account on another backend
    When both accounts turn notifications on
    Then each backend was asked for its own key and given its own subscription, from its own registration

  Scenario: mw-9rp4hu.23 AC2: removing an account unsubscribes it
    Given a second account on another backend that has notifications on
    When the second account is removed
    Then its subscription is cancelled and its registration dropped, and the first account's push stays on

  Scenario: mw-06ggew.151 AC1: a refused unsubscribe is tried once more, and the removed account's registration is dropped all the same
    Given a second account with notifications on, whose unsubscribe the browser refuses
    When the second account is removed
    Then the unsubscribe was tried twice, its registration is dropped and nothing is said

  Scenario: mw-06ggew.151 AC1: a subscription the phone cannot be rid of is said in plain words
    Given a second account with notifications on, whose unsubscribe and registration drop the browser refuses
    When the second account is removed
    Then the phone says it could not turn the notifications off, with none of the browser's words
    And the account is off the list

  Scenario: mw-06ggew.151 AC1: the first account has no registration to drop, so a refused unsubscribe is said
    Given two accounts with notifications on, where the browser refuses the first one's unsubscribe
    When the first account is removed
    Then the phone says it could not turn the notifications off, and the app's own registration stays

  Scenario: mw-06ggew.151 AC2: removing an account with nothing refused says nothing
    Given a second account with notifications on and a browser that refuses nothing
    When the second account is removed
    Then its registration is dropped and nothing is said

  Scenario: mw-06ggew.151 AC4: an unsubscribe that never answers is given up on, and the registration is dropped
    Given a second account with notifications on, whose unsubscribe is never answered
    When the second account is removed and the waits run out
    Then its registration is dropped and nothing is said of it

  Scenario: mw-06ggew.151 AC5: a getSubscription that never answers is given up on, and the registration is dropped
    Given a second account with notifications on, whose subscription is never answered for
    When the second account is removed and the waits run out
    Then its registration is dropped and nothing is said of it

  Scenario: mw-06ggew.151 sweep: a registration lookup that never answers is given up on, and it is said
    Given a second account with notifications on, whose registrations are never listed
    When the second account is removed and the waits run out
    Then the phone says it could not turn its notifications off
