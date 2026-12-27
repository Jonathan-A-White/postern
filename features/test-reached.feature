Feature: npm run test:reached runs the tests a change can reach, a smoke run first, and stops at a red stage (mw-svhwiaj.54)

  Scenario: AC-1: a changed screen runs the smoke list and its own tests, not the whole suite
    Given a branch that changed "src/cockpit/JobsScreen.tsx"
    When the short run is asked for
    Then the smoke list runs first
    And the steps of "features/jobs.feature" run after it
    And most test files are not run

  Scenario: AC-4: a red smoke run stops the rest
    Given a branch that changed "src/cockpit/JobsScreen.tsx"
    And a smoke test that fails
    When the short run is asked for
    Then nothing runs after the smoke list and the command fails

  Scenario: --list says why each file is picked and runs nothing
    Given a branch that changed "src/cockpit/JobsScreen.tsx"
    When the short run is asked for its list
    Then "features/steps/jobs.steps.tsx" is listed with "imports src/cockpit/JobsScreen.tsx"
    And no test is run
