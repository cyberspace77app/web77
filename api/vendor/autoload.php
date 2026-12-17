<?php

/**
 * Class loader for the vendored elliptic, big-number, and bigint libraries.
 * Account creation includes this file. It does not run Composer.
 */

declare(strict_types=1);

spl_autoload_register(static function (string $class): void {
    $roots = [
        "Elliptic\\" => __DIR__ . "/elliptic/",
        "BN\\" => __DIR__ . "/bn/",
        "BI\\" => __DIR__ . "/bigint/",
    ];
    foreach ($roots as $prefix => $dir) {
        $len = strlen($prefix);
        if (strncmp($class, $prefix, $len) !== 0) {
            continue;
        }
        $rel = str_replace("\\", "/", substr($class, $len));
        $file = $dir . $rel . ".php";
        if (is_file($file)) {
            require $file;
        }
        return;
    }
});
