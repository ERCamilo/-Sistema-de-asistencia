if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('test')) {
    const testScripts = [
        'js/tests/TestRunner.js',
        'js/tests/BusinessLogicTests.js',
        'js/tests/BatchedSaverTests.js',
        'js/tests/ModalTests.js',
        'js/tests/DataIntegrityTests.js',
        'js/tests/HelpTooltipTests.js',
        'js/tests/OnboardingCoreTests.js',
        'js/tests/OnboardingActionsTests.js',
        'js/tests/OnboardingPreviewTests.js',
        'js/tests/OnboardingApplyTests.js',
        'js/tests/OnboardingDemosTests.js',
        'js/tests/EmployeeProfileTests.js',
        'js/tests/AttendanceUITests.js',
        'js/tests/AnalyticsUITests.js',
        'js/tests/BrowserWorkflowTests.js'
    ];
    for (const src of testScripts) {
        const s = document.createElement('script');
        s.src = src;
        if (src.endsWith('.js') && src !== 'js/tests/TestRunner.js') s.type = 'module';
        document.body.appendChild(s);
    }
}
