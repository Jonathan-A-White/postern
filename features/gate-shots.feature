Feature: The gate takes the pictures only when something that can change a picture changed (mw-svhwiaj.48)

  Scenario: AC-1: a landing of server work takes no pictures
    Given a branch that changed "server/internal/api/register.go" and raised the version
    When the gate asks for its shots
    Then nothing is built and one line says the shots were skipped

  Scenario: AC-1: a change under src/ takes them as before
    Given a branch that changed "src/App.tsx" and raised the version
    When the gate asks for its shots
    Then it builds, runs the shots project and then the changed specs at the other sizes
