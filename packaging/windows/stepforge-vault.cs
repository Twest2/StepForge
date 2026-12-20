// Keeps a copy of a cloud sign-in in this Windows user's registry, encrypted
// with DPAPI for that user. app/credential-vault.js says why and when. Built
// into build/windows/stepforge-vault.exe by scripts/build-windows-helpers.js,
// apart from stepforge-hook.exe so that no program both watches input and
// reads sign-ins.
//
//   stepforge-vault.exe read <slot>            Prints the sign-in as base64.
//   stepforge-vault.exe write <slot> <sha256>  Saves the base64 sign-in on stdin.
using System;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

[assembly: AssemblyTitle("StepForge sign-in backup")]
[assembly: AssemblyDescription("Encrypts StepForge's own cloud sign-ins for the current Windows user")]

internal static class Program {
  // Changing this or a key name makes existing backups unreadable.
  private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("StepForge Google Drive");

  private static string KeyName(string slot) {
    if (slot == "google") return @"Software\StepForge\GoogleDrive";
    if (!Regex.IsMatch(slot, @"\A[a-z]+\z")) throw new ArgumentException("Invalid sign-in slot.");
    return @"Software\StepForge\Cloud-" + slot;
  }

  private static int Main(string[] args) {
    try {
      if (args.Length == 2 && args[0] == "read") {
        using (RegistryKey key = Registry.CurrentUser.OpenSubKey(KeyName(args[1]))) {
          string saved = key == null ? null : key.GetValue("SignIn") as string;
          if (!string.IsNullOrEmpty(saved)) {
            Console.Out.WriteLine(Convert.ToBase64String(
              ProtectedData.Unprotect(Convert.FromBase64String(saved), Entropy, DataProtectionScope.CurrentUser)));
          }
        }
        return 0;
      }
      if (args.Length == 3 && args[0] == "write") {
        byte[] secret = Convert.FromBase64String(Console.In.ReadToEnd().Trim());
        string saved = Convert.ToBase64String(ProtectedData.Protect(secret, Entropy, DataProtectionScope.CurrentUser));
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(KeyName(args[1]))) {
          key.SetValue("SignIn", saved);
          key.SetValue("SignInSha256", args[2]);
        }
        return 0;
      }
      Console.Error.WriteLine("This is part of StepForge and isn't meant to be started on its own.");
      return 2;
    } catch (Exception e) {
      Console.Error.WriteLine(e.Message);
      return 1;
    }
  }
}
