Feature: A backend swapped just after a message arrives loses neither its hook run nor its push (mw-ev7oyy.118)
  The live backend is swapped at every landing. The on-message hook waits a second before it runs, so a
  backend runs it once when it starts; a push goes out in the background, so a backend told to stop waits
  for the pushes in flight, 5 seconds at most. These scenarios run the real `postern` binary.

  Scenario: mw-ev7oyy.118 AC1: a backend started on a store that holds a message runs the on-message hook once
    Given a store that holds a message
    When a backend starts on it at home
    Then the on-message hook runs once, with no new message

  Scenario: mw-ev7oyy.118 AC1: a backend started as a standby does not run the hook at start
    Given a store that holds a message
    When a backend starts on it as a standby
    Then the on-message hook does not run

  Scenario: mw-ev7oyy.118 AC2: a backend told to stop waits for the push in flight
    Given a backend with a push in flight to a subscribed phone
    When the backend is told to stop
    Then it is still running while the push service has not answered
    And it ends cleanly once the push service answers

  Scenario: mw-ev7oyy.118 AC2: a backend told to stop does not wait for ever on a push that never ends
    Given a backend with a push in flight to a subscribed phone
    When the backend is told to stop
    Then it ends cleanly after about 5 seconds with the push still unanswered
