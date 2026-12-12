# Project Guidance

This project uses `general-os` as a semantic coordination layer above Git and
the selected native runtime.

Git owns repository state and recovery facts. The native runtime owns
execution, tools, approvals, and subordinate workers. Durable project intent,
task boundaries, dependencies, acceptance criteria, and material authority
exceptions belong in the project's own coordination state only when the intent
is a material high-level commitment that cannot be safely or economically
reconstructed from Git, project records, or native runtime evidence.
Establishing a coordination path alone does not promote routine execution
state; ordinary authorized work may remain native and direct.

## Code Exploration

For questions about code structure, symbols, or call paths, prefer CodeGraph
when it is available and this project has a `.codegraph/` index; use
`codegraph_explore` first. If CodeGraph is unavailable or this project is not
indexed, check GitNexus. Use direct search and reads for documentation,
configuration, files neither graph covers, or sources CodeGraph flags as stale.
Do not initialize or rebuild a CodeGraph index without user authorization.

Keep project-specific guidance, goals, and decisions in this repository. Do
not persist runtime IDs, heartbeats, temporary plans, worker registries, or
mirrored lifecycle state.
