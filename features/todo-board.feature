Feature: The To do board holds the Governor's own outside things, a column per list (mw-ev7oyy.4)

  Scenario: mw-ev7oyy.4 AC-2: To do shows each list as a column of its open cards and counts them on the tab
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    Then the board has a column titled "Title of mw-list" holding "Title of mw-list.1" and "Title of mw-list.2"
    And no card named "Title of mw-list.3" or "Title of mw-list.4" is shown
    And the To do tab shows the count 2

  Scenario: mw-ev7oyy.4 AC-2: Done queues a close for that card and greys it until the view drops it
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    And he taps Done on "Title of mw-list.1"
    Then a close action for "mw-list.1" waits in the outbox
    And the card "Title of mw-list.1" says "Done, waiting for the Mayor" and offers no Done button
    And the card "Title of mw-list.2" still offers Done
    When a newer view arrives without "mw-list.1"
    Then no card named "Title of mw-list.1" is shown

  Scenario: mw-ev7oyy.4 AC-6: a tap on a card turns it over to its back, and Back turns it again
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Do it after mw-other.7, then tell the Mayor."
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    Then the back of the card shows the notes "Do it after" and a link to the bead "mw-other.7"
    When he taps Back on the card
    Then the board shows the front of "Title of mw-list.1" again

  Scenario: mw-ev7oyy.4: with nothing on any list the board says so
    Given a view with no to do cards
    When the To do tab opens
    Then the board says "Nothing on your lists."
    And the To do tab shows no count

  Scenario: mw-ev7oyy.7 AC-1: Add a card at a list's foot shows it at once, pending, and queues a todo_add
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    And he adds the card "Buy bin bags" at the foot of the list "Title of mw-list"
    Then a todo_add for the list "mw-list" titled "Buy bin bags" waits in the outbox
    And the list "Title of mw-list" ends with the pending card "Buy bin bags"

  Scenario: mw-ev7oyy.7 AC-1: Edit on a card's back saves its title, shown at once and pending, as a todo_edit
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Do it after mw-other.7, then tell the Mayor."
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    And he taps Edit on the card, changes the title to "Renamed card" and saves
    Then a todo_edit for "mw-list.1" with the title "Renamed card" and no notes waits in the outbox
    And the card "Renamed card" is pending

  Scenario: mw-ev7oyy.7 AC-1: Dragging a card above another reorders the list at once and queues a todo_move
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    And he drags the card "Title of mw-list.2" above the card "Title of mw-list.1"
    Then a todo_move for "mw-list.2" before "mw-list.1" waits in the outbox
    And the list "Title of mw-list" shows "Title of mw-list.2" then "Title of mw-list.1", the first pending

  Scenario: mw-ev7oyy.7 AC-1: Dragging a card onto another list moves it there and names the list
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And a second list "mw-other" holding one open card
    When the To do tab opens
    And he drags the card "Title of mw-list.1" onto the foot of the list "Title of mw-other"
    Then a todo_move for "mw-list.1" to the list "mw-other" after "mw-other.1" waits in the outbox
    And the list "Title of mw-other" shows "Title of mw-other.1" then "Title of mw-list.1"
    And the list "Title of mw-list" shows only "Title of mw-list.2"

  Scenario: mw-ev7oyy.7 AC-1: Move down on a card's back is the keyboard's way to reorder
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    And he taps Move down on the card
    Then a todo_move for "mw-list.1" after "mw-list.2" waits in the outbox

  Scenario: mw-ev7oyy.7 AC-1: A change the Mayor never echoes is rolled back with a short note
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And a move of "mw-list.2" before "mw-list.1" that went three minutes ago and was never echoed
    When the To do tab opens
    Then the list "Title of mw-list" shows "Title of mw-list.1" then "Title of mw-list.2", neither pending
    And a note says the move was not done

  Scenario: mw-ev7oyy.7 AC-1: A change stays pending until the view has reached its echo
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And an edit of "mw-list.2" to "Renamed by hand" that went and was echoed at seq 9, the view being at seq 5
    When the To do tab opens
    Then the card "Renamed by hand" is pending
    When a newer view at seq 9 arrives with "mw-list.2" titled "Renamed by hand"
    Then the card "Renamed by hand" is not pending

  Scenario: mw-ev7oyy.15 AC-2: a card says in words when it is due or overdue, and is never red
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" is due tomorrow at 9:00
    And the card "mw-list.2" fell due yesterday at 18:30
    When the To do tab opens
    Then the card "Title of mw-list.1" says "due tomorrow" and is not overdue
    And the card "Title of mw-list.2" says "overdue since yesterday" and is overdue
    And neither card's due line is red

  Scenario: mw-ev7oyy.9 AC-2: the Due field on a card's back sets the due time as a todo_edit, shown at once and pending
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    Then Set due is not offered until a time is picked
    When he picks tomorrow at 17:00 as the due time and taps Set due
    Then a todo_edit for "mw-list.1" with that due time and nothing else waits in the outbox
    When he taps Back on the card
    Then the card "Title of mw-list.1" says "due tomorrow" and is not overdue
    And the card "Title of mw-list.1" is pending

  Scenario: mw-ev7oyy.9 AC-2: Clear due on the back sends an empty due and takes the time off the card
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" is due tomorrow at 9:00
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    And he taps Clear due on the card
    Then a todo_edit for "mw-list.1" with an empty due and nothing else waits in the outbox
    When he taps Back on the card
    Then the card "Title of mw-list.1" shows no due time

  Scenario: mw-ev7oyy.9 AC-1: a list's menu sorts its cards by due, the earliest first and the undated last, and puts the order back
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" is due in 5 days at 9:00
    And the card "mw-list.2" is due in 4 days at 9:00
    And a card "mw-list.5" with no due time, made last
    When the To do tab opens
    Then the list "Title of mw-list" shows "Title of mw-list.1", "Title of mw-list.2" then "Title of mw-list.5"
    When he chooses Sort by due in the menu of the list "Title of mw-list"
    Then the list "Title of mw-list" now reads "Title of mw-list.2", "Title of mw-list.1" then "Title of mw-list.5"
    And a card in the list "Title of mw-list" cannot be moved up or down while it is sorted by due
    When he chooses Sort by my order in the menu of the list "Title of mw-list"
    Then the list "Title of mw-list" is back to "Title of mw-list.1", "Title of mw-list.2" then "Title of mw-list.5"

  Scenario: mw-ev7oyy.15 AC-1: the star on a card marks it important with one tap and a second tap clears it
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    And he taps the star on "Title of mw-list.2"
    Then a todo_edit for "mw-list.2" marking it important and nothing else waits in the outbox
    And the star on "Title of mw-list.2" now offers to clear it
    And the card "Title of mw-list.2" is pending
    When he taps the star on "Title of mw-list.2"
    Then the outbox holds the todo_edit marking "mw-list.2" important, then one clearing it

  Scenario: mw-ev7oyy.15 AC-1: a card the view says is important shows its star filled, and it survives a reload
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.2" is important in the view
    When the To do tab opens
    Then the star on "Title of mw-list.2" offers to clear it
    And the star on "Title of mw-list.1" offers to mark it important

  Scenario: mw-ev7oyy.15 AC-3: a card due within 48 hours or overdue floats up, soonest first, then the important ones, then the rest
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And a card "mw-list.5" that is important, made last
    And a card "mw-list.6" due tomorrow at 9:00, made last
    And a card "mw-list.7" that fell due yesterday at 18:30, made last
    And a card "mw-list.8" due in 5 days at 9:00, made last
    When the To do tab opens
    Then the list "Title of mw-list" reads in order "Title of mw-list.7", "Title of mw-list.6", "Title of mw-list.5", "Title of mw-list.1", "Title of mw-list.2" then "Title of mw-list.8"

  Scenario: mw-ev7oyy.12 AC-1: a card whose notes end in an Open: line shows a chip for each link, and a tap opens the link, not the back
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Deep discipleship.\n\nOpen: [Kindle](kindle://book?action=open&asin=B0C74TJ712) · [Audible](https://www.audible.com/pd/B0CC36V9KG)"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the chips "Kindle" and "Audible" under its title
    And the card "Title of mw-list.1" has the chip links named "Open in Kindle" and "Open in Audible"
    When he taps the chip "Open in Audible" on the card "Title of mw-list.1"
    Then the chip "Open in Audible" opens "https://www.audible.com/pd/B0CC36V9KG" in a new tab
    And the chip "Open in Kindle" opens "kindle://book?action=open&asin=B0C74TJ712" in the same tab
    And the card "Title of mw-list.1" is still on its front, not done, with nothing waiting in the outbox

  Scenario: mw-ev7oyy.12 AC-1: a card with no Open: line shows no chips
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "A plain note with https://example.com/bare in it."
    When the To do tab opens
    Then the card "Title of mw-list.1" shows no chips

  Scenario: mw-ev7oyy.12 AC-1: an Open: line of five links shows the first four
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Open: [One](https://one.example/), [Two](https://two.example/), [Three](https://three.example/), [Four](https://four.example/), [Five](https://five.example/)"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the chips "One", "Two", "Three" and "Four" under its title

  Scenario: mw-ev7oyy.12 AC-1: an Open: line past the view's short summary of the notes still shows its chips
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has long notes, longer than the view's summary, ending "Open: [Kindle](kindle://book?action=open&asin=B0C74TJ712) · [Audible](https://www.audible.com/pd/B0CC36V9KG)"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the chips "Kindle" and "Audible" under its title

  Scenario: mw-ev7oyy.12 AC-6: a tel: chip opens in the same tab, for the phone's dialer
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Open: [Call the plumber](tel:+15555550123)"
    When the To do tab opens
    Then the chip "Open in Call the plumber" opens "tel:+15555550123" in the same tab

  Scenario: mw-ev7oyy.17 AC-2: a card with an Open: line per book names each chip's book, and its back shows each line whole
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Week 5.\n\nOpen: Deep Discipleship [Kindle](kindle://book?action=open&asin=B0C74TJ712) · [Audible](https://www.audible.com/pd/B0CC36V9KG)\nOpen: You Are a Theologian — [Kindle](kindle://book?action=open&asin=B07ZJZ1X3K) · [Audible](https://www.audible.com/pd/B07ZJYQWXR)"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the chips "Kindle · Deep Discipleship", "Audible · Deep Discipleship", "Kindle · You Are a Theologian" and "Audible · You Are a Theologian" under its title
    And the chip "Open Deep Discipleship in Kindle" opens "kindle://book?action=open&asin=B0C74TJ712" in the same tab
    And the chip "Open You Are a Theologian in Audible" opens "https://www.audible.com/pd/B07ZJYQWXR" in a new tab
    When he taps the card "Title of mw-list.1"
    Then the back of the card shows the lines "Open: Deep Discipleship Kindle · Audible" and "Open: You Are a Theologian — Kindle · Audible", each book beside its own links

  Scenario: mw-ev7oyy.14 AC-1: a list whose epic has a long title is headed by its short name, the whole title on its menu
    Given a list "mw-long" whose epic title is "Governor's Discipleship Institute list (Deep Discipleship, Weeks 4-6): last week's unfinished work and this week's pre-work, due at the next group meeting"
    When the To do tab opens
    Then the board has a column named "Governor's Discipleship Institute list" whose header is one line, cut with an ellipsis
    And the menu of the list "Governor's Discipleship Institute list" gives its whole title "Governor's Discipleship Institute list (Deep Discipleship, Weeks 4-6): last week's unfinished work and this week's pre-work, due at the next group meeting"

  Scenario: mw-ev7oyy.14 AC-1: a list whose epic has a todo_name is headed by that name
    Given a list "mw-long" whose epic title is "Governor's Discipleship Institute list (Deep Discipleship, Weeks 4-6): last week's unfinished work and this week's pre-work, due at the next group meeting"
    And the epic "mw-long" has the todo_name "Deep Discipleship"
    When the To do tab opens
    Then the board has a column named "Deep Discipleship" whose header is one line, cut with an ellipsis

  Scenario: mw-ev7oyy.14 AC-2: a card is one row with a small round check named Done and its title, and a tap on the check does what Done did
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    When the To do tab opens
    Then the card "Title of mw-list.1" has the round check "Done: Title of mw-list.1" and no button named just Done
    When he taps the round check of the card "Title of mw-list.1"
    Then a close action for "mw-list.1" waits in the outbox
    And the card "Title of mw-list.1" says "Done, waiting for the Mayor" and offers no Done button
    And the card "Title of mw-list.2" still offers Done

  Scenario: mw-ev7oyy.14 AC-1: the swipe hint shows until he has swiped once, and then not again
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And a second list "mw-other" holding one open card
    When the To do tab opens
    Then the board hints "Swipe sideways for the next list. Hold a card to move it."
    When he swipes the lists sideways
    Then the board shows no swipe hint
    When the To do tab is opened again
    Then the board still shows no swipe hint

  Scenario: mw-ev7oyy.22 AC-1: a card whose notes have a Text: line shows a Text button that opens his texting app to the person with the message filled in
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Ask Dad about Saturday.\n\nText: Dad +1 516-555-0123 | Hi Dad & Mum? Saturday #1\nLove 👍"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows a Text button named "Text Dad" under its title
    And the Text button "Text Dad" opens "sms:+15165550123?body=Hi%20Dad%20%26%20Mum%3F%20Saturday%20%231%0ALove%20%F0%9F%91%8D" in the same tab
    When he taps the Text button "Text Dad" on the card "Title of mw-list.1"
    Then the card "Title of mw-list.1" is still on its front, not done, with nothing waiting in the outbox

  Scenario: mw-ev7oyy.22 AC-1: a Text: line with no number opens his texting app with the message only, for him to pick the person
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Text: Running late & sorry, there by 7?"
    When the To do tab opens
    Then the Text button "Text" opens "sms:?body=Running%20late%20%26%20sorry%2C%20there%20by%207%3F" in the same tab

  Scenario: mw-ev7oyy.22 AC-2: a card with no Text: line shows no Text button
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Text Dad about Saturday.\n\nOpen: [Call Dad](tel:+15165550123)"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the chip "Call Dad" and no Text button

  Scenario: mw-ev7oyy.22 AC-1: a Text: line past the view's short summary of the notes still shows its Text button
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has long notes, longer than the view's summary, ending "Text: Dad +15165550123 | Hi Dad"
    When the To do tab opens
    Then the Text button "Text Dad" opens "sms:+15165550123?body=Hi%20Dad" in the same tab

  Scenario: mw-ev7oyy.23 AC-2: on Android the Text button opens Google Voice by name, not the phone's default texting app
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the phone is an Android phone running Chrome
    And the card "mw-list.1" has the notes "Text: Dad 5551234567 | Hi Dad, would Saturday suit you?"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows a Text button named "Text Dad" under its title
    And the Text button "Text Dad" opens "intent:5551234567?body=Hi%20Dad%2C%20would%20Saturday%20suit%20you%3F#Intent;scheme=sms;package=com.google.android.apps.googlevoice;S.sms_body=Hi%20Dad%2C%20would%20Saturday%20suit%20you%3F;S.browser_fallback_url=sms%3A5551234567%3Fbody%3DHi%2520Dad%252C%2520would%2520Saturday%2520suit%2520you%253F;end" in the same tab

  Scenario: mw-ev7oyy.28 AC-2: on Android a Text button with a name and no number opens Voice itself, never the Play Store, and copies the draft
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the phone is an Android phone running Chrome
    And the card "mw-list.1" has the notes "Text: Matthew Steele | Hi Matthew, are we on for Friday?"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows a Text button named "Text Matthew Steele" under its title
    And the Text button "Text Matthew Steele" opens "intent:#Intent;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;package=com.google.android.apps.googlevoice;S.browser_fallback_url=https%3A%2F%2Fvoice.google.com%2Fmessages;end" in the same tab
    When he taps the Text button "Text Matthew Steele" on the card "Title of mw-list.1"
    Then the clipboard holds "Hi Matthew, are we on for Friday?" and a toast says "Draft copied: pick Matthew Steele and paste"

  Scenario: mw-ev7oyy.26 AC-4: a card whose notes have an Email: line shows an Email button that opens his mail app to the person with the subject and the draft filled in
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Ask Luke.\n\nEmail: Luke luke@example.com | Push & alerts? #1 | Hi Luke,\nSee https://example.com/a?b=c&d=e\nThanks 👍"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows an Email button named "Email Luke" under its title
    And the Email button "Email Luke" opens "mailto:luke@example.com?subject=Push%20%26%20alerts%3F%20%231&body=Hi%20Luke%2C%0D%0ASee%20https%3A%2F%2Fexample.com%2Fa%3Fb%3Dc%26d%3De%0D%0AThanks%20%F0%9F%91%8D" in the same tab
    When he taps the Email button "Email Luke" on the card "Title of mw-list.1"
    Then the card "Title of mw-list.1" is still on its front, not done, with nothing waiting in the outbox

  Scenario: mw-ev7oyy.26 AC-2: a card with both a Text: and an Email: line shows both buttons, Text first
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Text: Dad +15165550123 | Hi Dad\n\nEmail: Luke luke@example.com | Hello | Hi Luke"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the buttons "Text Dad" then "Email Luke"

  Scenario: mw-ev7oyy.26 AC-3: an Email: line with no address shows no Email button, and the line stays as plain text on the back
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Email: Luke | Hello | Hi Luke"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows no Email button
    When he taps the card "Title of mw-list.1"
    Then the back of the card shows the notes "Email: Luke | Hello | Hi Luke" and no Email button

  Scenario: mw-ev7oyy.26 AC-4: an Email: line past the view's short summary of the notes still shows its Email button
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has long notes, longer than the view's summary, ending "Email: Luke luke@example.com | Hello | Hi Luke"
    When the To do tab opens
    Then the Email button "Email Luke" opens "mailto:luke@example.com?subject=Hello&body=Hi%20Luke" in the same tab

  Scenario: mw-ev7oyy.24 AC-1: a card whose notes have an Audible: line shows a Listen in Audible button that opens the book in the Audible app
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Read this.\n\nAudible: B0CC36V9KG"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows a Listen in Audible button under its title
    And the Listen in Audible button opens Audible's link for the book "B0CC36V9KG" in a new tab
    When he taps the Listen in Audible button on the card "Title of mw-list.1"
    Then the card "Title of mw-list.1" is still on its front, not done, with nothing waiting in the outbox

  Scenario: mw-ev7oyy.24 AC-1: a card whose notes link to audible.com/pd/ shows a Listen in Audible button, and one without shows none
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Deep discipleship.\n\nOpen: [Audible](https://www.audible.com/pd/B0CC36V9KG)"
    And the card "mw-list.2" also has the notes "Open: [Call Dad](tel:+15165550123)"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the chips "Audible" under its title
    And the Listen in Audible button opens Audible's link for the book "B0CC36V9KG" in a new tab
    And the card "Title of mw-list.2" shows no Listen in Audible button

  Scenario: mw-ev7oyy.24 AC-4: a Listen: Luke 15 line opens The Word of Promise at the start of the chapter, stamped with the time of the tap
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Listen: Luke 15"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows a Listen in Audible button under its title
    And the Listen in Audible button opens The Word of Promise "B003UC45I8" at 300423039 milliseconds
    When he taps the Listen in Audible button on the card "Title of mw-list.1"
    Then the Listen in Audible link carries the time of the tap

  Scenario: mw-ev7oyy.24 AC-5: a Listen: line names a chapter of any Audible book, opened at its start
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Audible: B0CC36V9KG single\nListen: You Are a Theologian ch 6 | 7733124"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows a Listen in Audible button under its title
    And the Listen in Audible button opens the single-part book "B0CC36V9KG" at 7733124 milliseconds

  Scenario: mw-ev7oyy.24 AC-1: an Audible: line past the view's short summary of the notes still shows its button
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has long notes, longer than the view's summary, ending "Audible: B0CC36V9KG"
    When the To do tab opens
    Then the Listen in Audible button opens Audible's link for the book "B0CC36V9KG" in a new tab

  Scenario: mw-ev7oyy.32 AC-1: a card whose notes have a When: line shows Add to Google Calendar and Download .ics, in floating local time
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Get it done.\n\nWhen: 2026-10-23 07:30 (his local time)"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows the calendar taps "Add to Google Calendar" then "Download .ics" under its title
    And the Add to Google Calendar tap opens Google's new event for "Title of mw-list.1" from "20261023T073000" to "20261023T080000" naming the bead "mw-list.1" in a new tab
    And the Download .ics tap saves "mw-list.1.ics" as a calendar from "20261023T073000" to "20261023T080000" titled "Title of mw-list.1" naming the bead "mw-list.1"

  Scenario: mw-ev7oyy.32 AC-1: a card with no When: line shows neither calendar tap
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Just do it. Call him when: it suits."
    When the To do tab opens
    Then the card "Title of mw-list.1" shows no calendar taps and no note about a When: line

  Scenario: mw-ev7oyy.32 AC-3: a When: line with a bad date shows neither calendar tap and a one-line note
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "When: 2026-02-30 07:30"
    When the To do tab opens
    Then the card "Title of mw-list.1" shows no calendar taps but a note that the When: line did not read

  Scenario: mw-ev7oyy.32 AC-4: the back of the card shows the same two calendar taps
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "When: 2026-10-23 07:30-08:15"
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    Then the back of the card shows the calendar taps "Add to Google Calendar" then "Download .ics", the first ending at "20261023T081500"

  Scenario: mw-ev7oyy.32 AC-4: a When: line past the view's short summary of the notes still shows its calendar taps
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has long notes, longer than the view's summary, ending "When: 2026-10-23 07:30"
    When the To do tab opens
    Then the Add to Google Calendar tap opens Google's new event for "Title of mw-list.1" from "20261023T073000" to "20261023T080000" naming the bead "mw-list.1" in a new tab

  Scenario: mw-06ggew.147 AC-1: a card he adds stays in its box when the phone refuses to write it
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the phone holds the next write
    When the To do tab opens
    And he types "Buy bin bags" at the foot of the list "Title of mw-list" and taps Add
    Then the new card's box and its Add and Cancel buttons are disabled
    And a second tap on Add writes nothing
    When the phone refuses the held write
    Then the board says the change was not saved
    And the new card's box still holds "Buy bin bags" with the cursor in it
    When he taps Add again
    Then a todo_add for the list "mw-list" titled "Buy bin bags" waits in the outbox
    And the list "Title of mw-list" shows the card "Buy bin bags" once
    And the board no longer says the change was not saved

  Scenario: mw-06ggew.147 AC-2: an edited title and notes stay in the form when the phone refuses to write them
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" has the notes "Old notes"
    And the phone holds the next write
    When the To do tab opens
    And he edits "Title of mw-list.1" to the title "Renamed card" with the notes "New notes" and taps Save
    Then the Title, the Notes, Save and Cancel are disabled
    And a second tap on Save writes nothing
    When the phone refuses the held write
    Then the board says the change was not saved
    And the form still holds "Renamed card" and "New notes" with the cursor in the Title box
    When he taps Save again
    Then a todo_edit for "mw-list.1" with the title "Renamed card" and the notes "New notes" waits in the outbox
    And the edit form is closed

  Scenario: mw-06ggew.147 AC-3: a move the phone refuses to write is said
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the phone refuses the next write
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    And he taps Move down on the card
    Then the board says the change was not saved
    And nothing waits in the outbox

  Scenario: mw-06ggew.147 AC-3: a due time the phone refuses to write is said
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the phone refuses the next write
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    And he picks tomorrow at 17:00 as the due time and taps Set due
    Then the board says the change was not saved
    And nothing waits in the outbox

  Scenario: mw-06ggew.147: a due time he clears stays in its field when the phone refuses the write
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the card "mw-list.1" is due tomorrow at 9:00
    And the phone refuses the next write
    When the To do tab opens
    And he taps the card "Title of mw-list.1"
    And he taps Clear due on the card
    Then the board says the change was not saved
    And the Due field still shows tomorrow at 9:00

  Scenario: mw-06ggew.147: a change refused after he has left To do is said in a toast
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the phone holds the next write
    When the To do tab opens
    And he taps the star on "Title of mw-list.2"
    And he leaves To do
    And the phone refuses the held write
    Then a toast says the change to "Title of mw-list.2" was not saved

  Scenario: mw-06ggew.154 AC-1: a Done the phone refuses to write is said as not saved, with none of the error's words
    Given a view with a list "mw-list" holding two open cards, a closed card and a card that is not a to do
    And the phone refuses the next write
    When the To do tab opens
    And he taps Done on "Title of mw-list.1"
    Then one toast says the change was not saved, with none of the error's words
    And nothing waits in the outbox
    And the card "Title of mw-list.1" offers Done again
