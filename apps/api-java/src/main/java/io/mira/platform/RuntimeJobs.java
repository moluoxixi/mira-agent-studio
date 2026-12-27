package io.mira.platform;

interface RuntimeJobs {
    void refresh(String tenant, String executionId);

    String prompt(String tenant, String jobId);

    String historyPrompt(String tenant, String jobId, String prior);

    String generate(String tenant, String jobId, String prompt);

    void complete(String tenant, String jobId, String answer);

    void failed(String tenant, String jobId, boolean retryable);

    void recheck(String tenant, String jobId);
}
