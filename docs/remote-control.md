# Remote control

Open the chats of your Mac on your Android phone, from anywhere. You can read answers while they are written, send messages, stop a chat, answer questions, and allow or refuse steps.

You need a Mac with Alter and a phone with Android 12 or newer. The Mac must be on, awake, online and running Alter. The Alter window can be closed.

## Set up your phone

Have your phone in your hand. It needs a screen lock.

1. On your Mac, open **Settings → Remote control** and click **Set up my phone**.
2. Point the camera of your phone at the code and tap the link. Open the downloaded file and tap **Install**. Phones warn about apps that do not come from the Play Store. Choose **Download anyway**, and turn on **Allow from this source** if your phone asks.
3. On your Mac, click **The app is on my phone**. Confirm with Touch ID or your password. A new code appears.
4. Open **Alter** on your phone, tap **Scan the code** and point it at the new code.
5. Your phone shows 6 digits. Type them on your Mac and confirm with Touch ID or your password.
6. Tap **Open my chats** on your phone.

The code works once and for a short time. Do not share a picture of it. If something goes wrong, or you cancel on your phone, click **Show a new code** and scan again. No phone is added until you type the right number and your phone has saved your Mac.

## Use it

- **Chats:** open a chat to read it. New text appears while the answer is written. The list starts with your newest and pinned chats. Older ones load when you scroll down. Archived chats stay on your Mac.
- **Search:** type a word of the title in **Search chats** to find any of your chats. While your Mac is not reachable, only the chats kept on your phone are searched.
- **New chat:** tap **New chat**, choose one of your projects or none, and write what Alter should do. The chat uses the default connection of your Mac and always starts in **Ask first**. You can change the mode on your Mac.
- **Send:** write a message and confirm with your fingerprint or the PIN of your phone. While a chat works, your message waits and goes next. If the answer before it fails, it waits until you send another message or click **Resume queue** on your Mac.
- **Stop:** ends the current answer. A message that was waiting comes back to the message box. If the connection drops at that moment, the chat shows it as not sent. Tap it to send it again or to put it back in the message box.
- **Allow or refuse:** a card shows what the agent wants to do. **Allow once** asks for your fingerprint or PIN. **Refuse** does not. A very long step can only be allowed on your Mac.
- **Questions:** choose an answer or write your own.
- **Notices:** your phone tells you when a chat needs you or an answer is done. The notice only says “Alter has news”. It shows no text of the chat.
- **Not sent:** if the connection breaks before a message arrives, the app says **Not sent. Tap to send it again.** Sending it again never runs it twice.

It works on Wi-Fi and on mobile data. You do not need to be on the same network as your Mac, and you do not need to change your router.

You cannot change the mode of a chat or send files from your phone yet. A message with a picture or a file says so, and you can see it on your Mac. When Codex asks something and goes on working, your phone tells you, but only your Mac shows the choices. Projects and connections are added on your Mac.

## Settings on your Mac

| Setting | What it does |
| --- | --- |
| **Remote control** | Off: no phone can open your chats. Your phones stay in the list for when you turn it on again |
| **Your phones** | Add another phone, or **Remove** one. The list shows when each one was added. A removed phone is disconnected at once. A phone that sends nothing for 14 days is removed by itself, with a reminder on day 10 |
| **Ask before each step when I write from the phone** | On: a message from your phone asks before each step, also in a chat in Auto |
| **Keep this Mac awake** | The Mac does not go to sleep by itself while remote control is on. Closing the lid still puts it to sleep |
| **Launch at login** | Starts Alter when the Mac starts, so your phone can connect after a restart |

## If you lose your phone

On your Mac, open **Settings → Remote control** and click **Remove** beside the phone. It cannot open your chats any more. Without your fingerprint or PIN, nobody can open the app, send a message or allow a step.

## If it does not work

| What you see | What to do |
| --- | --- |
| Your Mac is not reachable | Check that the Mac is awake, online and running Alter, and that remote control is on. The phone connects again by itself |
| The phone was removed | Scan a new code. If the app was closed for a long time after you removed it, it may only say that your Mac is not reachable. Open the settings in the app, tap **Disconnect this phone** and scan a new code |
| The code does not work any more | Click **Show a new code** on your Mac |
| No notices | In the settings of the app, turn on notices. Some phones hold back notices of apps you use little. Allow Alter to run in the background in the settings of your phone |
| Remote control is off and Alter cannot read its list of phones | Click **Start over** on your Mac and add your phone again |

## What is sent, and to whom

The phone and the Mac talk to each other directly when the network allows it, and through a relay server of the iroh project when it does not. Everything between them is encrypted from end to end, so a relay cannot read your chats. It can see that two devices are connected, their internet addresses and how much they send. To use your own relay, open **My phone cannot connect → Use other connection servers**.

Notices go through Google, encrypted for your phone. Google can see when a notice is sent, not what it says.

Nothing starts before you set up a phone. Your Mac keeps its list of phones in `remote.json` and a short record of what phones did in `remote.log`, both in the app data folder. The record holds no text of your chats. Your phone keeps the list and the newest messages of the last 10 chats you opened, locked with your screen lock. You can read them when your Mac is away. The app asks GitHub if a newer version is out. GitHub sees the internet address of your phone. **Disconnect this phone** in the app deletes it.
