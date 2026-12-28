Feature: Talk line turns are records of their own, and the line is a small state machine (mw-j0f2d.7)

  Scenario: AC-1: a turn survives encode and decode
    Given a turn 3 of talk "talk-1" saying "What landed today?" on model "sonnet" after a cut
    When the turn is encoded and decoded
    Then the decoded turn is the one he made
    And the encoded turn names the talk "talk-1" and turn 3

  Scenario: AC-1: optional fields stay out of a turn that does not use them
    Given a turn 1 of talk "talk-2" saying "Hello" on no model without a cut
    When the turn is encoded and decoded
    Then the decoded turn is the one he made
    And the encoded turn has no model and no cut

  Scenario: AC-1: words that are not a turn do not decode as one
    Then plain text, a message body and a malformed turn all decode to nothing

  Scenario: AC-1: a turn is delivered as class talk to the Mayor
    Given the Mayor's key is known
    When he delivers a turn 2 of talk "talk-3" saying "Why?"
    Then one record of class "talk" is posted to the Mayor
    And the Mayor reads the turn he made
    And no summary rides in the clear

  Scenario: AC-2: holding the button listens, and releasing with words sends a turn
    Given the line is idle
    When he holds the button for talk "talk-4"
    Then the line is listening
    When he releases with the words "What landed today?"
    Then the line is sending
    And the turn to send is turn 1 of "talk-4" saying "What landed today?" with no cut
    When the turn has been sent at 1000
    Then the line is waiting

  Scenario: AC-2: releasing with no words, or cancelling, goes back to idle
    Given the line is idle
    When he holds the button for talk "talk-5"
    And he releases with the words "   "
    Then the line is idle
    When he holds the button again for talk "talk-5"
    And he cancels
    Then the line is idle again
    And nothing is left to send

  Scenario: AC-2: an answer is spoken and the line goes back to idle
    Given the line is waiting on turn 1 of "talk-6"
    When the Mayor answers "Three things landed." on model "sonnet"
    Then the line is speaking "Three things landed."
    And the chip says "sonnet" answered
    When the speaking ends
    Then the line is idle

  Scenario: AC-2: a holding answer is spoken, then the line waits for the real one
    Given the line is waiting on turn 1 of "talk-7"
    When the Mayor says holding "One moment."
    Then the line is speaking "One moment."
    When the speaking ends
    Then the line is waiting
    When the Mayor answers "Done: two landings." on model "opus"
    Then the line is now speaking "Done: two landings."

  Scenario: AC-2: the real answer cuts across a holding answer still being spoken
    Given the line is waiting on turn 1 of "talk-8"
    When the Mayor says holding "One moment."
    And the Mayor answers "Done." on model "opus"
    Then the line is speaking "Done."

  Scenario: AC-2: a tap cuts the answer, and his next turn says so
    Given the line is speaking "A long answer." for turn 1 of "talk-9"
    When he cuts the answer
    Then the line is idle
    When he holds the button for talk "talk-9"
    And he releases with the words "Skip that."
    Then the turn to send is turn 2 of "talk-9" saying "Skip that." with a cut

  Scenario: AC-2: holding the button over a spoken answer cuts it and listens
    Given the line is speaking "A long answer." for turn 1 of "talk-10"
    When he holds the button for talk "talk-10"
    Then the line is listening
    When he releases with the words "Stop."
    Then the turn to send is turn 2 of "talk-10" saying "Stop." with a cut
    And nothing else is said

  Scenario: AC-2: the Mayor is here: thinking at 8 s, give-up at 90 s (mw-j0f2d.30)
    Given the line is waiting on turn 1 of "talk-15" since 1000 and the Mayor is here
    Then the line is not yet thinking
    When the clock reads 8000
    Then the line is still not thinking
    When the clock then reads 9000
    Then the line is thinking
    When the clock afterwards reads 40000
    Then the line is still waiting
    When the clock reads 90000 again
    Then the line is waiting still
    When the clock reads 91000 once more
    Then the line is idle
    And the line says "The Mayor has not answered yet. If it lands, it will play."

  Scenario: AC-2: the Mayor is away: give-up at 60 s (mw-j0f2d.30, mw-am3yjh.5)
    Given the line is waiting on turn 1 of "talk-11" since 1000 and the Mayor is away
    When the clock reads 31000
    Then the line is still waiting
    And the line is not yet thinking
    When the clock then reads 60000
    Then the line is waiting still
    When the clock afterwards reads 61000
    Then the line is idle
    And the line says "The Mayor has not answered yet. If it lands, it will play."

  Scenario: AC-2: the Mayor seen here while he thinks keeps the longer wait even when his wait drops (mw-j0f2d.30)
    Given the line is waiting on turn 1 of "talk-17" since 1000 and the Mayor is here
    When the clock reads 9000
    Then the line is thinking
    When the Mayor's wait drops and the clock then reads 40000
    Then the line is still waiting
    And the line is thinking

  Scenario: AC-2: a late answer replaces the give-up line (mw-j0f2d.30)
    Given the line is waiting on turn 1 of "talk-16" since 1000 and the Mayor is away
    When the clock reads 61000
    Then the line says "The Mayor has not answered yet. If it lands, it will play."
    When the Mayor answers "Late." on model "sonnet"
    Then the line is speaking "Late."
    And the line says nothing went wrong

  Scenario: AC-2: an answer to an earlier turn that lands once he has gone on is spoken when the line is idle (mw-am3yjh.5)
    Given the line is waiting on turn 1 of "talk-62" since 1000 and the Mayor is away
    When the clock reads 61000
    And he holds the button for talk "talk-62"
    And he releases with the words "Can you answer that?"
    And the turn has been sent at 62000
    And he cuts the wait
    And the Mayor answers turn 1 with "The late answer." on model "sonnet"
    Then the line is speaking "The late answer."
    And the line says nothing went wrong
    When the speaking ends
    Then the line is idle

  Scenario: AC-2: an answer to an earlier turn that lands while the next turn is waiting is left to the log, not spoken over it (mw-am3yjh.5)
    Given the line is waiting on turn 1 of "talk-63" since 1000 and the Mayor is away
    When the clock reads 61000
    And he holds the button for talk "talk-63"
    And he releases with the words "Can you answer that?"
    And the turn has been sent at 62000
    And the Mayor answers turn 1 with "The late answer." on model "sonnet"
    Then the line is waiting for turn 2
    And the late answer is for the log

  Scenario: AC-2: an answer while hidden is announced, not spoken (mw-j0f2d.29)
    Given the line is waiting on turn 1 of "talk-40"
    When the Mayor answers "Three things landed." while he is away from the app
    Then the line is holding "Three things landed." unspoken
    And the announcement says "The Mayor answered" with a buzz and none of the answer's words

  Scenario: AC-2: the unspoken answer speaks on return (mw-j0f2d.29)
    Given the line is waiting on turn 1 of "talk-41"
    And the Mayor answers "Three things landed." while he is away from the app
    When he comes back to the app
    Then the line is speaking "Three things landed." and it is no longer unspoken
    When the speaking ends
    Then the line is idle

  Scenario: AC-2: a holding answer while hidden is not queued to speak later (mw-j0f2d.29)
    Given the line is waiting on turn 1 of "talk-42"
    When the Mayor says holding "One moment." while he is away from the app
    Then the line is waiting

  Scenario: AC-2: an answer to another talk or turn is ignored
    Given the line is waiting on turn 1 of "talk-12"
    When the Mayor answers "Wrong talk." for turn 1 of "other-talk"
    And the Mayor answers "Old turn." for turn 5 of "talk-12" too
    Then the line is waiting

  Scenario: AC-2: a failed send goes back to idle and gives the turn number back
    Given the line is idle
    When he holds the button for talk "talk-13"
    And he releases with the words "Hello"
    And the send fails
    Then the line is idle
    And the line says "Could not keep that on this phone. Try again."
    When he holds the button again for talk "talk-14"
    And he then releases with the words "Hello again"
    Then the turn to send is turn 1 of "talk-14" saying "Hello again" with no cut

  Scenario: AC-1: a failed send keeps his words and Try again resends them as the same turn
    Given the line is idle
    When he holds the button for talk "talk-30"
    And he releases with the words "Hello there"
    And the send fails
    Then the line is idle
    And the line says "Could not keep that on this phone. Try again."
    And the line still holds the unsent words "Hello there"
    When he asks to try again
    Then the turn to send is turn 1 of "talk-30" saying "Hello there" with no cut
    When the send goes through
    Then the line is waiting
    And the line holds no unsent words

  Scenario: AC-1: a turn longer than the cap is sent as parts, none cut, and still sent (mw-8ifimx.16)
    Given the line is idle
    When he holds the button for talk "talk-31"
    And he releases with 40000 words
    Then the line is sending
    And the turn goes as several records numbered part 1 to n of n, each within the cap, joining to every word

  Scenario: AC-3: Call me while the phone knows the backend is unreachable goes on chain (mw-a0ih0.4, the phone must know it since mw-o14xubc)
    Given the Mayor's key is known, the backend cannot be reached and WhatsOnChain lists one coin
    When he delivers a call request saying "Call me" at 1790000000 while the phone is offline
    Then the request went on chain
    And WhatsOnChain was sent one section 4 transaction with the record, the anchor payment and change
    And the Mayor reads that record as a request saying "Call me" at 1790000000
    And this phone keeps its sent copy under the chain id

  Scenario: AC-3: a typed post goes on chain when the phone knows the backend cannot be reached (mw-a0ih0.12, the phone must know it since mw-o14xubc)
    Given the Mayor's key is known, the backend cannot be reached and WhatsOnChain lists one coin
    When he delivers a message saying "Hello" while the phone is offline
    Then the message went on chain and its sent row reads "On chain, not yet received"
    And WhatsOnChain was sent one section 4 transaction with the record, the anchor payment and change

  Scenario: mw-gq6.965 AC-5: a post sent on chain reads received only once the backend has its record
    Given the Mayor's key is known, the backend cannot be reached and WhatsOnChain lists one coin
    When he delivers a message saying "Hello" while the phone is offline
    Then the message went on chain and its sent row reads "On chain, not yet received"
    When the backend's own copy of that record comes back
    Then its sent row reads "Received on chain"

  Scenario: AC-3: a post with a picture does not go on chain, it waits (mw-a0ih0.12)
    Given the Mayor's key is known, the backend cannot be reached and WhatsOnChain lists one coin
    When he tries to deliver a message with a picture while the phone is offline
    Then the delivery fails and WhatsOnChain was never asked

  Scenario: AC-3: a Call me while the phone knows it is offline goes on chain without trying the backend (mw-a0ih0.4)
    Given the Mayor's key is known, the backend cannot be reached and WhatsOnChain lists one coin
    When he delivers a call request saying "Call me" at 1790000000 while the phone is offline
    Then the request went on chain
    And the backend was never tried

  Scenario: AC-2: the model is chosen per talk and rides on his turns
    Given the line is idle
    When he picks the model "opus"
    And he holds the button for talk "talk-15"
    And he releases with the words "Think hard."
    Then the turn to send is turn 1 of "talk-15" saying "Think hard." on model "opus"
    When the talk ends
    Then the line is idle
    And the line has no model

  Scenario: AC-2: the Mayor ending the talk ends it for both
    Given the line is waiting on turn 1 of "talk-16"
    When the Mayor ends the talk
    Then the line is idle
    And the line has no talk

  Scenario: AC-3: a talk record is absent from channel lists, unread counts and Needs
    Given a stored channel message "Real message" and a stored talk record "Spoken words"
    When Talk opens and the badges are read
    Then the channel list shows "Real message" and never "Spoken words"
    And the unread count is 1
    And Needs has no entry for the talk record

  Scenario: AC-1: Call me sends a call request: a record of class call with the words and the time
    Given the Mayor's key is known
    When he delivers a call request saying "Call me" at 1790000000
    Then one record of class "call" is posted to the Mayor
    And the Mayor reads a request saying "Call me" at 1790000000
    And no summary rides in the clear

  Scenario: mw-06ggew.69 AC-1: an account switch while an answer is spoken still marks it heard in the account it came to
    Given an answer "Three things landed." he has not heard is being spoken on the first account's Talk line
    When he switches to a second account
    Then nothing is being read aloud and there is no speaking bar
    And the answer's row reads heard in the first account

  Scenario: mw-06ggew.85 AC-1: a playing answer stops at an account switch and the bar is gone
    Given an answer "Three things landed." he has not heard is being spoken on the first account's Talk line
    When he switches to a second account
    Then nothing is being read aloud and there is no speaking bar
    When he switches back to the first account
    Then the answer is on the Talk line and it does not start by itself

  Scenario: mw-06ggew.85 AC-2: an answer left paused in the speaking bar stops at an account switch and counts as heard
    Given an answer "Three things landed." he has not heard is being spoken on the first account's Talk line
    And he goes to another screen where the answer waits paused in the speaking bar
    When he switches to a second account
    Then nothing is being read aloud and there is no speaking bar
    And the answer's row reads heard in the first account
    When he switches back to the first account
    And he opens the Talk line again
    Then the answer is on the Talk line and it does not start by itself

  Scenario: mw-06ggew.101 AC-1: a switch of account that fails leaves the Talk line idle, and the answer plays again when asked
    Given an answer "Three things landed." he has not heard is being spoken on the first account's Talk line
    When a switch to a second account is refused by the phone
    Then nothing is being read aloud and there is no speaking bar
    And the Talk line is idle, showing "Three things landed." as not being spoken
    And the answer's row reads heard in the first account
    When he taps "Read the answer aloud"
    Then "Three things landed." is being read aloud

  Scenario: mw-06ggew.157: a turn made on a line he left is shown once on the line open on that talk
    Given a line open on talk "t-left" with nothing to wait for after turn 1
    When turn 2 "which day" made on a line he left is handed to it, twice
    Then the line waits for the answer to turn 2
    And its log shows "which day" once
