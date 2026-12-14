import { useEffect, useState } from "react";

/** The value once it has stopped changing for a moment. */
export function useDebounced(value: string, ms = 300) {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        const t = setTimeout(() => setSettled(value), ms);
        return () => clearTimeout(t);
    }, [value, ms]);
    return settled;
}
