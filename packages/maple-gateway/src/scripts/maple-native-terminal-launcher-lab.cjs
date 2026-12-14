'use strict';
// Standalone native feasibility lab. Requires exact generic launch approval.
// No live runtime mutation, external process attachment, or arbitrary PID kill.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const net=require('node:net');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const pin='8f007aecc4a59e2302f4aac70eb8cab51c9aa83a932d1fdcc0cd631561f7c1dd';
function checked(p){assert.ok(!fs.lstatSync(p).isSymbolicLink());assert.equal(fs.realpathSync.native(p).toLowerCase(),path.resolve(p).toLowerCase());return p}
function locate(){
 const root=fs.realpathSync.native(os.tmpdir()),labs=fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()&&e.name.startsWith('maple-conpty-lab-')).map(e=>path.join(root,e.name)).filter(p=>{try{return hash(fs.readFileSync(checked(path.join(p,'package-lock.json'))))===pin}catch{return false}});
 assert.equal(labs.length,1,'exact retained lab required');
 const pkg=checked(path.join(labs[0],'node_modules','node-pty'));
 const pins={'package.json':'f8b6a14f7022c14f1cd5d109486f5dacd32bffb63a9a63e38eced37dacb47439','lib/windowsTerminal.js':'c3a65716f53fed0135a8a633373d5f9c2ab092544d651f27ef0a67096dd3bcd9','lib/windowsPtyAgent.js':'8636d16b38266112204061a22b135734177c242837982fd3a4055be726efa64a','lib/windowsConoutConnection.js':'1440f70908fb1f55911ac8e936a1230f68a9c00c03096fcef6788eac6aad9d62','lib/worker/conoutSocketWorker.js':'3e4bac095ac3870c3248a7302f5d10217de625f30c32b7000fe48a34788e47ac','lib/terminal.js':'5ed5cd66a766afba4a04093284e999f8516d41936501839055800b10eca5d304','prebuilds/win32-x64/conpty.node':'ee8f4e6f4dad71939eecfda11de249400e34bfefe4c8b48af13f3b5476f4035b','prebuilds/win32-x64/conpty/conpty.dll':'7c7430632052ff703540b68371ec43821820aa1335d8e11dfbcd9ff00e9daaed','prebuilds/win32-x64/conpty/OpenConsole.exe':'d1fe7faa62f9e955e2ac2371f95d7e5513df4d496255097158f979c94782c5fc','prebuilds/win32-x64/conpty_console_list.node':'879dd94cfc79f1e263a00077597ae9448a5394b7d193381aaa50d992a1f91090'};
 for(const [n,h] of Object.entries(pins))assert.equal(hash(fs.readFileSync(checked(path.join(pkg,n)))),h,'package drift');
 return pkg;
}
const csharp=String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
public static class MapleJobContainmentLab {
 [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
  public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
  public uint LimitFlags;
  public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
  public uint ActiveProcessLimit;
  public UIntPtr Affinity;
  public uint PriorityClass, SchedulingClass;
 }
 [StructLayout(LayoutKind.Sequential)] struct IoCounters {
  public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
 }
 [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
  public BasicLimits BasicLimitInformation;
  public IoCounters IoInfo;
  public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
 }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct StartupInfo {
  public uint cb;
  public IntPtr reserved, desktop, title;
  public uint x,y,xsize,ysize,xchars,ychars,fill,flags;
  public ushort show,reserved2;
  public IntPtr reservedPointer, stdin, stdout, stderr;
 }
 [StructLayout(LayoutKind.Sequential)] struct StartupInfoEx { public StartupInfo startup; public IntPtr attributes; }
 [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process, thread; public uint pid, tid; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr attrs,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int kind,ref ExtendedLimits info,uint length);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr buffer,uint size,out uint returned);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref UIntPtr size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attr,IntPtr value,UIntPtr size,IntPtr previous,IntPtr returned);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcessW(string app,StringBuilder command,IntPtr processAttrs,IntPtr threadAttrs,bool inherit,uint flags,IntPtr env,string cwd,ref StartupInfoEx startup,out ProcessInfo info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool result);
 [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint rights,bool inherit,uint pid);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
 [StructLayout(LayoutKind.Sequential)] struct Accounting {
  public long TotalUserTime,TotalKernelTime,ThisPeriodTotalUserTime,ThisPeriodTotalKernelTime;
  public uint TotalPageFaultCount,TotalProcesses,ActiveProcesses,TotalTerminatedProcesses;
 }
 [DllImport("kernel32.dll",SetLastError=true,EntryPoint="QueryInformationJobObject")] static extern bool QueryAccounting(IntPtr job,int kind,out Accounting info,uint size,out uint returned);
 static uint Active(IntPtr job){Accounting a;uint n;Must(QueryAccounting(job,1,out a,(uint)Marshal.SizeOf(typeof(Accounting)),out n),"job_accounting");return a.ActiveProcesses;}
 static void Must(bool ok,string reason){if(!ok)throw new InvalidOperationException(reason+":"+Marshal.GetLastWin32Error());}
 static bool Member(IntPtr proc,IntPtr job){bool yes;Must(IsProcessInJob(proc,job,out yes),"membership_query");return yes;}
 static HashSet<uint> Members(IntPtr job){
  const int cap=64;int size=8+IntPtr.Size*cap;IntPtr buf=Marshal.AllocHGlobal(size);
  try{
   uint ret;Must(QueryInformationJobObject(job,3,buf,(uint)size,out ret),"job_pid_list");
   int assigned=Marshal.ReadInt32(buf,0),listed=Marshal.ReadInt32(buf,4);
   Must(assigned==listed&&listed>=1&&listed<=cap,"job_pid_count");
   var result=new HashSet<uint>();
   for(int i=0;i<listed;i++){long pid=Marshal.ReadIntPtr(buf,8+i*IntPtr.Size).ToInt64();Must(pid>0&&pid<=UInt32.MaxValue,"bad_job_pid");Must(result.Add((uint)pid),"duplicate_job_pid");}
   return result;
  }finally{Marshal.FreeHGlobal(buf);}
 }
 static string Quote(string s){if(String.IsNullOrEmpty(s)||s.IndexOf('"')>=0||s.EndsWith("\\")||s.IndexOf('\0')>=0)throw new ArgumentException("unsafe lab path");return "\""+s+"\"";}
 [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetNamedPipeClientProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint pid);
 public static string Run(string node,string fixture,string cwd,string ready,string pipeName){
  if(IntPtr.Size!=8)throw new InvalidOperationException("x64_required");
  IntPtr job=IntPtr.Zero,list=IntPtr.Zero,jobValue=IntPtr.Zero;bool listReady=false;
  ProcessInfo pi=new ProcessInfo();var handles=new List<IntPtr>();var watch=Stopwatch.StartNew();
  using(var pipe=new System.IO.Pipes.NamedPipeServerStream(pipeName, System.IO.Pipes.PipeDirection.InOut,1,System.IO.Pipes.PipeTransmissionMode.Byte,System.IO.Pipes.PipeOptions.Asynchronous)){
  try{
   if(!System.Text.RegularExpressions.Regex.IsMatch(pipeName, @"\Amaple-pty-lab-[0-9a-f]{64}\z"))throw new ArgumentException("invalid_pipe_name");
   job=CreateJobObjectW(IntPtr.Zero,@"Global\MapleTerminal-"+pipeName.Substring(14));
   int createError=Marshal.GetLastWin32Error();
   Must(job!=IntPtr.Zero,"create_job");
   if(createError==183)throw new InvalidOperationException("job_name_collision");
   // Once the permit is observed, keep the named job open through worker cleanup.
   string permit=Environment.GetEnvironmentVariable("MAPLE_TERMINAL_LAUNCH_PERMIT");
   if(permit!=null){
    if(!File.Exists(permit))throw new InvalidOperationException("launch_fenced:0");
    Environment.SetEnvironmentVariable("MAPLE_TERMINAL_LAUNCH_PERMIT",null);
   }
   var limits=new ExtendedLimits();limits.BasicLimitInformation.LimitFlags=0x2000;
   Must(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(ExtendedLimits))),"set_job_limits");
   Must(!Member(GetCurrentProcess(),job),"supervisor_in_own_job");
   UIntPtr size=UIntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
   Must(size.ToUInt64()>0&&size.ToUInt64()<65536,"attribute_size");
   list=Marshal.AllocHGlobal((int)size.ToUInt64());Must(InitializeProcThreadAttributeList(list,1,0,ref size),"attribute_init");listReady=true;
   jobValue=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(jobValue,job);
   Must(UpdateProcThreadAttribute(list,0,new IntPtr(0x0002000D),jobValue,(UIntPtr)IntPtr.Size,IntPtr.Zero,IntPtr.Zero),"job_list_attribute");
   var startup=new StartupInfoEx();startup.startup.cb=(uint)Marshal.SizeOf(typeof(StartupInfoEx));startup.attributes=list;
   Must(CreateProcessW(node,new StringBuilder(Quote(node)+" "+Quote(fixture)+" "+Quote(ready)),IntPtr.Zero,IntPtr.Zero,false,0x08080004,IntPtr.Zero,cwd,ref startup,out pi),"create_contained_host");
   Must(Member(pi.process,job),"host_not_contained_before_resume");Must(ResumeThread(pi.thread)==1,"resume_owned_host");
   var stop=new ManualResetEvent(false);
   var connect=pipe.BeginWaitForConnection(null,null);
   if(!connect.AsyncWaitHandle.WaitOne(7000))throw new InvalidOperationException("worker_connect_timeout");
   pipe.EndWaitForConnection(connect);
   uint peer;Must(GetNamedPipeClientProcessId(pipe.SafePipeHandle,out peer),"query_pipe_peer");
   if(peer!=pi.pid || WaitForSingleObject(pi.process,0)!=258)throw new InvalidOperationException("worker_identity_mismatch");
   Console.WriteLine("MAPLE_OWNED_PIPE");Console.Out.Flush();
   var reader=new Thread(()=>{try{Console.OpenStandardInput().CopyTo(pipe);}catch{}finally{stop.Set();}});reader.IsBackground=true;reader.Start();
   var output=new Thread(()=>{try{pipe.CopyTo(Console.OpenStandardOutput());}catch{stop.Set();}});output.IsBackground=true;output.Start();
   bool forced=false;
   while(WaitForSingleObject(pi.process,0)==258&&!stop.WaitOne(25)&&watch.ElapsedMilliseconds<28000){}
   if(WaitForSingleObject(pi.process,0)==258){forced=true;Must(TerminateJobObject(job,76),"terminate_owned_job");}
   var drain=Stopwatch.StartNew();
   while(Active(job)>0&&drain.ElapsedMilliseconds<800)Thread.Sleep(20);
   if(Active(job)>0){forced=true;Must(TerminateJobObject(job,76),"terminate_remaining_members");}
   // TerminateJobObject is asynchronous with respect to process handle signaling.
   // Wait for BOTH accounting and the original retained process handle.
   uint active=Active(job), hostWait=WaitForSingleObject(pi.process,0);
   while((active!=0||hostWait==258)&&drain.ElapsedMilliseconds<6000){
    Must(hostWait==0||hostWait==258,"host_wait_failed");
    Thread.Sleep(20);active=Active(job);hostWait=WaitForSingleObject(pi.process,0);
   }
   if(active!=0||hostWait!=0)throw new InvalidOperationException("job_drain_unverified_"+active+"_"+hostWait+":0");
   if(!output.Join(2000))throw new InvalidOperationException("output_drain_timeout");
   return "{\"peerVerified\":true,\"activeZero\":true,\"hostSignaled\":true,\"creationTimeJobAssignment\":true,\"forced\":"+(forced?"true":"false")+"}";

  }finally{
   if(job!=IntPtr.Zero)CloseHandle(job);
   foreach(IntPtr h in handles)CloseHandle(h);
   if(pi.thread!=IntPtr.Zero)CloseHandle(pi.thread);
   if(pi.process!=IntPtr.Zero)CloseHandle(pi.process);
   if(listReady)DeleteProcThreadAttributeList(list);
   if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);
   if(jobValue!=IntPtr.Zero)Marshal.FreeHGlobal(jobValue);
  }
  }
 }
}
`;

module.exports={checked,locate,hash,csharp};
