<?php
declare(strict_types=1);
require __DIR__ . '/e2ee-catalogue-capacity.php';
if (!$enabled) throw new RuntimeException('E2EE_PAGED_FIXTURE_NOT_ENABLED');
