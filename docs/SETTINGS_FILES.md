# Share settings with a file

Export your StepForge settings to a file, then import it on other computers. You choose which settings people can change afterwards.

> [!WARNING]
> Locks prevent changes in Settings, but anyone can replace them by importing another file.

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

The AI API key is left out unless you include it. It's saved in the file as plain text, so anyone who can open the file can use it. Use a key with a spending limit that you can revoke, and delete the file when you're done. After importing, StepForge keeps the key encrypted. Anyone who imports it can export it again, even if it's locked.

## Change or remove locks

Import another file. Its locks replace all the earlier ones, whoever made it, and settings it doesn't lock can be changed again. To remove every lock, import a file with nothing locked.

If the earlier file locked an API key and the new file has no key, StepForge removes that key.

## What a file can't hold

Brand profiles have their own export in **Settings → Branding**. Account sign-ins, the guide storage folder, window sizes and recent folders are never included.

## Edit a file by hand

The file is JSON with one setting per line. Delete a line to leave that setting out. StepForge refuses the whole file if a value isn't valid.
