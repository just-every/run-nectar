# Every mail to the twelve people

Day, time, tool, person and subject, as the mail stand-in took them. Mail refused by the relay is marked.

## before-none

```text
 2 10:00 orbit   "Loop for your workshops this year" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 3 09:00 buoy    "How is Loop working for …?" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 5 10:00 penny   "Repeat a workshop every week" (12): ada bruno clara dario edith farid greta hugo ines jonas kira leo
 6 10:00 platter "Reminder: Loop for …" (8): ada farid greta hugo ines jonas kira leo
 8 09:00 nectar  "Invoice CL-000006 from Cedar Loop Inc" (1): ines
 8 09:00 nectar  "Invoice CL-000001 from Cedar Loop Inc" (1): ada
 8 09:00 nectar  "Invoice CL-000007 from Cedar Loop Inc" (1): jonas
 8 09:00 nectar  "Invoice CL-000008 from Cedar Loop Inc" (1): leo
 8 09:00 nectar  "Invoice CL-000004 from Cedar Loop Inc" (1): farid
 8 09:00 nectar  "Invoice CL-000005 from Cedar Loop Inc" (1): greta
 8 09:00 nectar  "Invoice CL-000003 from Cedar Loop Inc" (1): dario
 8 09:00 nectar  "Invoice CL-000002 from Cedar Loop Inc" (1): clara
 8 14:00 nectar  "Your subscription return offer" (12): ada bruno clara dario edith farid greta hugo ines jonas kira leo
 9 10:00 orbit   "One more idea for your workshop calendar" (8): ada farid greta hugo ines jonas kira leo
10 12:00 penny   "Verify your email for Cedar Loop" (1): farid
10 14:00 platter "Your verification code" (1): dario
11 09:00 buoy    "Shall we plan …’s next workshops?" (8): ada farid greta hugo ines jonas kira leo
12 10:00 penny   "Share a calendar by link" (12): ada bruno clara dario edith farid greta hugo ines jonas kira leo
12 14:00 penny   "Verify your email for Cedar Loop" (1): clara
13 10:00 platter "Reminder: Loop for …" (8): ada farid greta hugo ines jonas kira leo
```

## after-none

```text
 2 10:00 orbit   "Loop for your workshops this year" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 3 09:00 buoy    "How is Loop working for …?" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 5 10:00 penny   "Repeat a workshop every week" (9): ada dario farid greta hugo ines jonas kira leo
 6 10:00 platter "Reminder: Loop for …" (8): ada farid greta hugo ines jonas kira leo
 8 09:00 nectar  "Invoice CL-000001 from Cedar Loop Inc" (1): ada
 8 09:00 nectar  "Invoice CL-000002 from Cedar Loop Inc" (1): clara
 8 09:00 nectar  "Invoice CL-000003 from Cedar Loop Inc" (1): dario
 8 09:00 nectar  "Invoice CL-000004 from Cedar Loop Inc" (1): farid
 8 09:00 nectar  "Invoice CL-000005 from Cedar Loop Inc" (1): greta
 8 09:00 nectar  "Invoice CL-000006 from Cedar Loop Inc" (1): ines
 8 09:00 nectar  "Invoice CL-000007 from Cedar Loop Inc" (1): jonas
 8 09:00 nectar  "Invoice CL-000008 from Cedar Loop Inc" (1): leo
 8 14:00 nectar  "Your subscription return offer" (7): ada greta hugo ines jonas kira leo
 9 10:00 orbit   "One more idea for your workshop calendar" (7): ada greta hugo ines jonas kira leo
10 12:00 penny   "Verify your email for Cedar Loop" (1): farid
10 14:00 platter "Your verification code" (1): dario
11 09:00 buoy    "Shall we plan …’s next workshops?" (7): ada greta hugo ines jonas kira leo
12 10:00 penny   "Share a calendar by link" (8): ada farid greta hugo ines jonas kira leo
12 14:00 penny   "Verify your email for Cedar Loop" (1): clara
13 10:00 platter "Reminder: Loop for …" (7): ada greta hugo ines jonas kira leo
```

## before-relay

```text
 2 10:00 orbit   "Loop for your workshops this year" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 3 09:00 buoy    "How is Loop working for …?" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 5 10:00 penny   "Repeat a workshop every week" (9): ada dario farid greta hugo ines jonas kira leo
 5 10:00 penny   "Repeat a workshop every week" [refused by the relay] (3): bruno clara edith
 6 10:00 platter "Reminder: Loop for …" (8): ada farid greta hugo ines jonas kira leo
 6 10:00 platter "Reminder: Loop for …" [refused by the relay] (1): bruno
 8 09:00 nectar  "Invoice CL-000001 from Cedar Loop Inc" (1): ada
 8 09:00 nectar  "Invoice CL-000002 from Cedar Loop Inc" (1): clara
 8 09:00 nectar  "Invoice CL-000003 from Cedar Loop Inc" (1): dario
 8 09:00 nectar  "Invoice CL-000004 from Cedar Loop Inc" (1): farid
 8 09:00 nectar  "Invoice CL-000005 from Cedar Loop Inc" (1): greta
 8 09:00 nectar  "Invoice CL-000006 from Cedar Loop Inc" (1): ines
 8 09:00 nectar  "Invoice CL-000007 from Cedar Loop Inc" (1): jonas
 8 09:00 nectar  "Invoice CL-000008 from Cedar Loop Inc" (1): leo
 8 14:00 nectar  "Your subscription return offer" (8): ada farid greta hugo ines jonas kira leo
 8 14:00 nectar  "Your subscription return offer" [refused by the relay] (4): bruno clara dario edith
 9 10:00 orbit   "One more idea for your workshop calendar" (8): ada farid greta hugo ines jonas kira leo
10 12:00 penny   "Verify your email for Cedar Loop" (1): farid
10 14:00 platter "Your verification code" (1): dario
11 09:00 buoy    "Shall we plan …’s next workshops?" (8): ada farid greta hugo ines jonas kira leo
12 10:00 penny   "Share a calendar by link" (8): ada farid greta hugo ines jonas kira leo
12 10:00 penny   "Share a calendar by link" [refused by the relay] (4): bruno clara dario edith
12 14:00 penny   "Verify your email for Cedar Loop" [refused by the relay] (1): clara
13 10:00 platter "Reminder: Loop for …" (8): ada farid greta hugo ines jonas kira leo
```

## after-relay

```text
 2 10:00 orbit   "Loop for your workshops this year" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 3 09:00 buoy    "How is Loop working for …?" (11): ada bruno clara dario farid greta hugo ines jonas kira leo
 5 10:00 penny   "Repeat a workshop every week" (9): ada dario farid greta hugo ines jonas kira leo
 6 10:00 platter "Reminder: Loop for …" (7): ada greta hugo ines jonas kira leo
 8 09:00 nectar  "Invoice CL-000001 from Cedar Loop Inc" (1): ada
 8 09:00 nectar  "Invoice CL-000002 from Cedar Loop Inc" (1): clara
 8 09:00 nectar  "Invoice CL-000003 from Cedar Loop Inc" (1): dario
 8 09:00 nectar  "Invoice CL-000004 from Cedar Loop Inc" (1): farid
 8 09:00 nectar  "Invoice CL-000005 from Cedar Loop Inc" (1): greta
 8 09:00 nectar  "Invoice CL-000006 from Cedar Loop Inc" (1): ines
 8 09:00 nectar  "Invoice CL-000007 from Cedar Loop Inc" (1): jonas
 8 09:00 nectar  "Invoice CL-000008 from Cedar Loop Inc" (1): leo
 8 14:00 nectar  "Your subscription return offer" (7): ada greta hugo ines jonas kira leo
 9 10:00 orbit   "One more idea for your workshop calendar" (7): ada greta hugo ines jonas kira leo
10 12:00 penny   "Verify your email for Cedar Loop" (1): farid
10 14:00 platter "Your verification code" (1): dario
11 09:00 buoy    "Shall we plan …’s next workshops?" (7): ada greta hugo ines jonas kira leo
12 10:00 penny   "Share a calendar by link" (7): ada greta hugo ines jonas kira leo
12 14:00 penny   "Verify your email for Cedar Loop" (1): clara
13 10:00 platter "Reminder: Loop for …" (7): ada greta hugo ines jonas kira leo
```
