# Share settings with a file

Export your StepForge settings to a file, then import it on other computers. You choose which settings people can change afterwards.

> [!WARNING]
> Locks stop people changing settings in StepForge. They don't stop someone who edits StepForge's files on the computer.

## Export

1. Set up StepForge the way you want it.
2. Open **Settings → General → Import and export settings** and choose **Export**.
3. Pick a choice for each setting:

   | Choice | What happens on import |
   | --- | --- |
   | Included | The setting is applied, and people can change it later. |
   | Locked | The setting is applied, and people can't change it. |
   | Left out | Nothing changes. |

4. Choose **Export** and save the file.

The first time, everything is set to **Recommended**. It locks the AI settings and includes guide reviews, language, privacy, Wiki.js defaults, placeholders and the update check, and leaves out everything else, including the API key.

StepForge remembers your choices for next time, except the API key.

## Import

1. Open **Settings → General → Import and export settings** and choose **Import**.
2. Check the list of changes, then choose **Import**.

StepForge reloads with the new settings.

## API key

The AI API key is left out unless you include it. It's saved in the file as plain text, so anyone who can open the file can use it. Use a key with a spending limit that you can revoke, and delete the file when you're done. After importing, StepForge keeps the key encrypted.

## Change or remove locks

Only the StepForge that made a locked file can update its locks, because each file carries that computer's lock ID.

- **Change them:** export again on the same computer, then import the new file on the others.
- **Remove them where you made the file:** choose **Remove locks** in the same place.
- **Remove them elsewhere:** import a new file from the same computer with nothing locked.
- **If you no longer have that computer:** close StepForge, then delete `settings-locks.json` from the `settings` folder in the data folder shown in **Settings → About**.

## What a file can't hold

Brand profiles have their own export in **Settings → Branding**. Account sign-ins, the guide storage folder, window sizes and recent folders are never included.

## Edit a file by hand

The file is JSON with one setting per line. Delete a line to leave that setting out. StepForge refuses the whole file if a value isn't valid.
