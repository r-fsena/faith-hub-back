USE faith_events_test_guard;
CREATE TABLE environment_marker (id INT PRIMARY KEY, purpose VARCHAR(100) NOT NULL);
INSERT INTO environment_marker VALUES (1, 'ISOLATED_LOCAL_EVENTS_FIXTURE_ONLY');
