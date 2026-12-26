Feature: A new build waits for his tap and then loads once (mw-yxwtth.1)

  Scenario: AC-1: a worker waiting behind the one in control shows Update ready, tap to reload
    Given Postern is open on a phone whose service worker has a newer build waiting
    Then the update banner reads "Update ready, tap to reload"

  Scenario: AC-2: no waiting worker shows no banner
    Given Postern is open on a phone with nothing waiting
    Then there is no update banner

  Scenario: AC-3: the tap tells the waiting worker to take over and the page reloads once when it has
    Given Postern is open on a phone whose service worker has a newer build waiting
    When he taps the update banner
    Then the waiting worker is sent SKIP_WAITING
    And the banner goes dead and says "Updating…"
    When the new worker takes control twice over
    Then the page has reloaded exactly once

  Scenario: AC-4: the app looks for an update on start, on return to the foreground and every 30 minutes
    Given Postern is open on a phone with nothing waiting
    Then it has looked for an update once
    When the phone brings Postern back to the foreground
    Then it has looked for an update twice
    When 30 minutes pass
    Then it has looked for an update 3 times

  Scenario: mw-he81zu AC-5: a build that has not taken over within the patience loads anyway, once
    Given Postern is open on a phone whose service worker has a newer build waiting
    When he taps the update banner
    And the new worker does not take over for 10 seconds
    Then the page has reloaded exactly once

  Scenario: mw-mr4xgrw.108 AC-1: a tap the old version will not let go of says to close the app and open it again
    Given he tapped Update ready and the page reloaded while the old version would not let go
    Then the update banner reads "Close the app and open it again to finish the update."
    And the update banner has no button
    When the new worker takes control at last
    Then the page reloads once more and there is no update banner

  Scenario: mw-wn2cic4 AC-1: a server that never answers for the changelog still gets Update ready
    Given a newer build is waiting and the server never answers for its changelog
    Then there is no update banner yet
    When 10 seconds pass
    Then the update banner reads "Update ready, tap to reload"

  Scenario: mw-wn2cic4 AC-2: a changelog that begins to arrive and then stalls still gets Update ready
    Given a newer build is waiting and its changelog begins to arrive and then stalls
    Then there is no update banner yet
    When 30 seconds pass
    Then the update banner reads "Update ready, tap to reload"
