using System.Diagnostics;

namespace CoffeeMigrator;

// Keep the legacy .NET command usable without maintaining a second SQL/TLS implementation.
// Node's canonical runner owns env loading, verified TLS, DDL handling and resume checks.
public static class Migrator
{
    public static async Task<int> RunAsync(string[] arguments)
    {
        if (arguments.Any(argument => argument != "--status"))
        {
            Console.Error.WriteLine("Supported argument: --status. See npm run db:migrate.");
            return 1;
        }

        var script = FindScript();
        if (script is null)
        {
            Console.Error.WriteLine("Cannot find database/migrate.js. Run this launcher from the Brewfolio checkout.");
            return 1;
        }

        var root = Path.GetDirectoryName(Path.GetDirectoryName(script))!;
        var start = new ProcessStartInfo("node") { UseShellExecute = false, WorkingDirectory = root };
        start.ArgumentList.Add("--env-file-if-exists=" + Path.Combine(root, ".env"));
        start.ArgumentList.Add(script);
        foreach (var argument in arguments) start.ArgumentList.Add(argument);

        try
        {
            using var child = Process.Start(start);
            if (child is null) return 1;
            await child.WaitForExitAsync();
            return child.ExitCode;
        }
        catch
        {
            Console.Error.WriteLine("Cannot start the Node migration runner. Install the project's supported Node.js version.");
            return 1;
        }
    }

    private static string? FindScript()
    {
        foreach (var start in new[] { Directory.GetCurrentDirectory(), AppContext.BaseDirectory })
        {
            for (var directory = new DirectoryInfo(start); directory is not null; directory = directory.Parent)
            {
                var candidate = Path.Combine(directory.FullName, "database", "migrate.js");
                if (File.Exists(candidate)) return candidate;
            }
        }
        return null;
    }
}
