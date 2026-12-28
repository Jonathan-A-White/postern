Feature: After an outage the phone goes back to the backend by itself (mw-gq6.276)

  Scenario: mw-gq6.276 AC-1: the app opens while the backend does not answer, and once it answers the line is Live and what waited goes by the direct road
    Given the app opens while the backend does not answer and the chain does
    And he sends "Are you there?"
    When 30 seconds pass
    Then the badge shows "Live from the chain"
    And the message "Are you there?" is queued and not sent
    When the backend answers again
    And 1 minute passes
    Then the connection reads "live"
    And the badge shows "Live"
    And the message "Are you there?" went by the direct road

  Scenario: mw-gq6.1573 AC-1: the app opens while the backend does not answer, the /api/me it asked just before the backend answers again never gets an answer, and the line is Live within 20 seconds
    Given the app opens while the backend does not answer and the chain does
    When 3 seconds pass
    And the backend answers again
    And 20 seconds pass
    Then the connection reads "live"
    And the badge shows "Live"

  Scenario: mw-gq6.1573 AC-2: the /api/me asked in the loop, after a first that failed, never gets an answer, and the line is Live within 20 seconds of the backend answering again
    Given the app opens while the backend does not answer and the chain does
    When it asks /api/me again after the first asking failed
    And 1 second passes
    And the backend answers again
    And 20 seconds pass
    Then the connection reads "live"
    And the badge shows "Live"

  Scenario Outline: mw-gq6.1573 AC-3: the /api/me that was given up is answered late with <late>, and nothing changes
    Given the app opens while the backend does not answer and the chain does
    When 3 seconds pass
    And the backend answers again
    And 12 seconds pass
    Then the connection reads "live"
    When the given-up /api/me is answered late with <late>
    Then the connection still reads "live"
    And the Mayor's key is still the one pinned, with no other offered

    Examples:
      | late              |
      | another Mayor key |
      | no licence        |

  Scenario: mw-gq6.1573 AC-4: a slow /api/me from a backend that answers every probe is asked once and is not cut
    Given the app opens against a backend that is slow to answer /api/me
    When 10 seconds pass
    And the backend answers /api/me
    And 5 seconds pass
    Then the connection reads "live"
    And /api/me was asked once, while a probe was answered

  Scenario: mw-gq6.1573: a stream reconnect waiting on a sign-in code that never comes is cut short too
    Given the app is Live
    When the stream drops as the backend stops answering
    And 12 seconds pass
    And the backend answers again
    And 10 seconds pass
    Then the connection reads "live"
