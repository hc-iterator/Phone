
            __thread int test_var = 42;
            int tls_check() {
                return test_var;
            }
        