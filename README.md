# Assessment Disaggregation
 
This software calculates value-added learning scores accounting for guessing.  The software reads in nearly any exam format and exam questions can appear in different locations in the pretest and posttest.

More information about this software at [https://www.assessmentdisaggregation.org/](https://www.assessmentdisaggregation.org/).

## Using with AI assistants (MCP)

The app includes a [Model Context Protocol](https://modelcontextprotocol.io/) server, so assistants such as Claude can run the analyses on exam files on your computer. Started with `--mcp`, the app opens no windows and communicates over stdin/stdout.

On macOS, with the app in the Applications folder, add this to your MCP client's configuration (for Claude Desktop, `claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "assessment-disaggregation": {
      "command": "/Applications/Assessment Disaggregation.app/Contents/MacOS/Assessment Disaggregation",
      "args": ["--mcp"]
    }
  }
}
```

| Tool | Purpose |
| --- | --- |
| `analyze_questions` | Matched question analysis |
| `analyze_students` | Matched student analysis |
| `unmatched_results` | Raw pretest and posttest averages, by question or student |
| `lookup_critical_values` | Critical values for Gamma and GammaGain |

For example: *"Analyze ~/Documents/pretest.csv and ~/Documents/posttest.csv."* You can also give an assessment map and a student list.

- **Give the location of each file** instead of attaching it to the chat, since the app reads files directly from your computer. On a Mac, select the file in Finder and press Option+Command+C to copy its path.
- **Results are saved as a CSV** in the same folder as the posttest, for example `posttest - question analysis.csv`, unless you ask for a different location. Existing files are never overwritten.

**Student privacy:** results are sent to the AI assistant you use. By default the tools return only question-level results, averages and standard deviations. Rows containing student IDs are returned only if the assistant sets `include_students`, so check that option before approving a tool call. The saved CSV always contains the full results, including student IDs for the student analyses.
