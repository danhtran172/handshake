using System.Runtime.InteropServices;

namespace DoubleTaskbar.App.Status;

/// <summary>
/// Master volume of the default playback device (Core Audio). The default device changes when headphones connect,
/// so every call looks it up again. Call from an STA thread (the UI thread).
/// </summary>
public static class AudioVolume
{
    private static Guid s_context = Guid.Empty;

    /// <summary>Level 0..1 and mute; null without a playback device.</summary>
    public static (float Level, bool Muted)? Read()
    {
        if (Endpoint() is not { } endpoint)
        {
            return null;
        }

        try
        {
            endpoint.GetMasterVolumeLevelScalar(out var level);
            endpoint.GetMute(out var muted);
            return (level, muted);
        }
        catch (COMException)
        {
            return null;
        }
        finally
        {
            Marshal.ReleaseComObject(endpoint);
        }
    }

    public static void SetLevel(float level) => Use(endpoint => endpoint.SetMasterVolumeLevelScalar(Math.Clamp(level, 0f, 1f), ref s_context));

    public static void SetMuted(bool muted) => Use(endpoint => endpoint.SetMute(muted, ref s_context));

    private static void Use(Action<IAudioEndpointVolume> action)
    {
        if (Endpoint() is not { } endpoint)
        {
            return;
        }

        try
        {
            action(endpoint);
        }
        catch (COMException)
        {
            // The device went away between the lookup and the call.
        }
        finally
        {
            Marshal.ReleaseComObject(endpoint);
        }
    }

    private static IAudioEndpointVolume? Endpoint()
    {
        IMMDeviceEnumerator? enumerator = null;
        IMMDevice? device = null;
        try
        {
            enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
            if (enumerator.GetDefaultAudioEndpoint(EDataFlow.Render, ERole.Multimedia, out device) != 0 || device is null)
            {
                return null;
            }

            var iid = typeof(IAudioEndpointVolume).GUID;
            return device.Activate(ref iid, 0x17 /* CLSCTX_ALL */, 0, out var volume) == 0 ? (IAudioEndpointVolume)volume : null;
        }
        catch (COMException)
        {
            return null;
        }
        finally
        {
            if (device is not null)
            {
                Marshal.ReleaseComObject(device);
            }

            if (enumerator is not null)
            {
                Marshal.ReleaseComObject(enumerator);
            }
        }
    }

    private enum EDataFlow
    {
        Render = 0,
    }

    private enum ERole
    {
        Multimedia = 1,
    }

    [ComImport]
    [Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator;

    [ComImport]
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig]
        int EnumAudioEndpoints(EDataFlow dataFlow, uint stateMask, out nint devices);

        [PreserveSig]
        int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role, out IMMDevice device);
    }

    [ComImport]
    [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig]
        int Activate(ref Guid iid, uint clsCtx, nint activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
    }

    [ComImport]
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        void RegisterControlChangeNotify(nint notify);

        void UnregisterControlChangeNotify(nint notify);

        void GetChannelCount(out uint count);

        void SetMasterVolumeLevel(float levelDb, ref Guid context);

        void SetMasterVolumeLevelScalar(float level, ref Guid context);

        void GetMasterVolumeLevel(out float levelDb);

        void GetMasterVolumeLevelScalar(out float level);

        void SetChannelVolumeLevel(uint channel, float levelDb, ref Guid context);

        void SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);

        void GetChannelVolumeLevel(uint channel, out float levelDb);

        void GetChannelVolumeLevelScalar(uint channel, out float level);

        void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);

        void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }
}
