if (-not ('MemoryProbe' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class MemoryProbe {
    [StructLayout(LayoutKind.Sequential)]
    public struct Counters {
        public uint Size, PageFaultCount;
        public UIntPtr PeakWorkingSet, WorkingSet, PeakPagedPool, PagedPool, PeakNonPagedPool, NonPagedPool, PagefileUsage, PeakCommit, PrivateBytes, PrivateWorkingSet;
        public ulong SharedCommit;
    }
    [DllImport("psapi.dll", SetLastError=true)]
    static extern bool GetProcessMemoryInfo(IntPtr process, out Counters counters, uint size);
    public static Counters Read(IntPtr handle) {
        Counters result;
        if(!GetProcessMemoryInfo(handle, out result, (uint)Marshal.SizeOf(typeof(Counters)))) {
            throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        }
        return result;
    }
}
"@
}
function Save-Usage([string]$label,[System.Diagnostics.Process]$proc) {
    $proc.Refresh()
    $at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $mem=[MemoryProbe]::Read($proc.Handle)
    if($proc.HasExited){
        $threads=0
        $handles=0
        $phase='exit'
    }else{
        try {
            $handles=$proc.HandleCount
            $threads=$proc.Threads.Count
            $phase='live'
        } catch {
            if (!$proc.HasExited) {throw}
            $handles=0
            $threads=0
            $phase='exit'
        }
    }
    $line="$at,$label,$($mem.PrivateBytes),$($mem.WorkingSet),$handles,$threads,$([int64]$proc.TotalProcessorTime.TotalMilliseconds),$($mem.PeakCommit),$($mem.PeakWorkingSet),$phase,$($mem.PrivateWorkingSet)"
    [System.IO.File]::AppendAllText($usagePath, $line + [Environment]::NewLine)
}
