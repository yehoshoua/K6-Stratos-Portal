export function testWizardErrorLabel(error: unknown) {
  const code = error instanceof Error ? error.cause : undefined;
  switch (code) {
    case "s3_missing": return "wizardS3Missing";
    case "s3_backend": return "wizardS3Backend";
    case "s3_runner": return "wizardS3Runner";
    case "s3_timeout": return "wizardS3Timeout";
    case "s3_cleanup": return "wizardS3Cleanup";
    case "s3_denied": return "wizardS3Denied";
    case "s3_unavailable": return "wizardS3Unavailable";
    case "s3_size": return "wizardS3Size";
    case "s3_invalid": return "wizardS3Invalid";
    case "s3_failed": return "wizardS3Failed";
    case "payload_invalid": return "wizardPayloadRejected";
    case "payload_changed": return "wizardPayloadChanged";
    case "payload_setup": return "wizardPayloadSetup";
    default: return undefined;
  }
}
