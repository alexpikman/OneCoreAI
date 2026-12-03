import { diagnoseAgentDocumentation } from '../server/agentDocumentationDiagnostics';

try {
  const report = diagnoseAgentDocumentation(process.cwd(), {
    fixMinorFormatting: process.argv.includes('--fix'),
  });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Не удалось проверить документацию агентов.');
  process.exitCode = 1;
}
