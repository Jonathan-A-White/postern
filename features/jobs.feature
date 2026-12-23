Feature: The Jobs page shows each by-hand job's progress from a feed the factory keeps current (mw-6ww.166.1)

  Scenario: mw-6ww.166.1 AC2: Home shows a Jobs chip with the count of open jobs
    Given the backend has the job "pantry-count" titled "Pantry count" with 3 shelves, 1 done on every check, updated 5 minutes ago
    And the backend has the job "bulletins" titled "Bulletins" with 2 shelves, 2 done on every check, updated 5 minutes ago
    When Home opens
    Then the Jobs chip says "Jobs · 1 open"

  Scenario: mw-6ww.166.1 AC2: Home shows no Jobs chip while there is no job
    Given the backend has no jobs
    When Home opens
    Then the backend was asked for the jobs
    And Home shows no Jobs chip

  Scenario: mw-qtu3zvz.318 AC4: with no job feeds there is no Jobs chip on Home and the Jobs page says there are none
    Given the backend has no jobs
    When Home opens
    Then Home shows no Jobs chip
    When the Jobs page opens
    Then the page says "No jobs yet"
    And the page says "A job appears here once the factory keeps a feed for it."

  Scenario: mw-6ww.166.1 AC2: the Jobs page lists a job with its title, N of M done and when it was updated
    Given the backend has the job "pantry-count" titled "Pantry count" with 354 shelves, 120 done on every check, updated 5 minutes ago
    When the Jobs page opens
    Then the job "Pantry count" says "120 of 354 done"
    And the job "Pantry count" says "Updated 5 min ago"

  Scenario: mw-6ww.166.1 AC2: a job's page lists its items in the feed's order with a mark per check, and marks and scrolls to where you are
    Given the backend has the job "pantry-count" titled "Pantry count" with 4 shelves, 1 done on every check, updated 5 minutes ago
    When the page of the job "pantry-count" opens
    Then the items are listed in the order "Shelf 1, Shelf 2, Shelf 3, Shelf 4"
    And the item "Shelf 1" has all three checks ticked
    And the item "Shelf 2" has its checks "counted" and "labelled" not yet done
    And the item "Shelf 2" is marked "You are here" and was scrolled to
    And the page says "Updated 5 min ago"

  Scenario: mw-6ww.166.1 AC3: a job whose items are all done shows Done and sits under the Done fold
    Given the backend has the job "pantry-count" titled "Pantry count" with 3 shelves, 1 done on every check, updated 5 minutes ago
    And the backend has the job "bulletins" titled "Bulletins" with 2 shelves, 2 done on every check, updated 5 minutes ago
    When the Jobs page opens
    Then the job "Pantry count" is listed
    And the job "Bulletins" is not listed
    When the Done fold is opened
    Then the job "Bulletins" is now listed
    When the job "Bulletins" is opened
    Then the page says "Done"

  Scenario: mw-6ww.166.1 AC4: a job of 354 items draws every row, and does not draw the rows over and over
    Given the backend has the job "pantry-count" titled "Pantry count" with 354 shelves, 120 done on every check, updated 5 minutes ago
    When the page of the job "pantry-count" opens
    Then all 354 items are drawn, no row more than 2 times

  Scenario: mw-6ww.166.1 AC2: the Jobs page says so when the backend cannot be read, and Try again asks again
    Given the backend is down
    When the Jobs page opens
    Then the page says "The jobs could not be read"
    When the backend comes back with the job "pantry-count" titled "Pantry count" with 3 shelves, 1 done on every check, updated 5 minutes ago
    And Try again is tapped
    Then the job "Pantry count" is listed
